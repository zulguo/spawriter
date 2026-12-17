/**
 * Executor Supervisor — manages per-execute Worker processes (W11 §9.1/§16.6).
 *
 * Spawns a child process for each user code execution, communicates via IPC
 * using WorkerIpcCodec, enforces timeouts and resource budgets, and supervises
 * the process tree. Per ADR-001, each worker handles exactly one execution.
 */

import { fork, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkerIpcCodec, type WorkerMessage, type InitPayload, type ExecutePayload, type ResultPayload } from './worker-ipc.js';
import { ProcessGuard } from './process-guard.js';
import { ResourceBudget } from './resource-budget.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SupervisorConfig {
  /** Max concurrent active workers. Default: 4. */
  maxActive?: number;
  /** Max total workers (including idle). Default: 10. */
  maxWorkers?: number;
  /** Worker idle timeout in ms. Default: 300000 (5min). */
  idleTimeoutMs?: number;
  /** Max heap per worker in MiB. Default: 384. */
  maxHeapMib?: number;
  /** Global worker heap budget in MiB. Default: 2048. */
  globalBudgetMiB?: number;
  /** Max processes tracked by ProcessGuard. Default: 20. */
  maxProcesses?: number;
  /** Shared ProcessGuard instance (creates an internal one if omitted). */
  guard?: ProcessGuard;
  /** Shared ResourceBudget instance (creates an internal one if omitted). */
  budget?: ResourceBudget;
  /** Grace period (ms) for a resolved worker to exit before SIGKILL. Default: 3000. */
  exitGraceMs?: number;
  /** Worker script path. Auto-detected if omitted. */
  workerScript?: string;
  /** Relay port for CDP connections. Auto-detected if omitted. */
  relayPort?: number;
}

export interface TabInfo {
  tabId: number;
  url?: string;
  targetId?: string;
}

export interface ExecuteRequest {
  sessionId: string;
  code: string;
  timeoutMs: number;
  requestId: string;
  executeEpoch: number;
  state: Record<string, unknown>;
  stateRevision: number;
  /** Tab info for Playwright to find the right page. */
  tabInfo?: TabInfo;
  /** Working directory for the execution. */
  cwd?: string;
}

export interface ExecuteResponse {
  requestId: string;
  success: boolean;
  /** For Playwright mode: { text, images, screenshots, isError } */
  value?: unknown;
  error?: { code: string; message: string; stack?: string };
  stateCandidate?: Record<string, unknown>;
  stateRevision?: number;
  workerPid?: number;
  durationMs?: number;
}

interface ActiveWorker {
  id: string;
  process: ChildProcess;
  sessionId: string;
  requestId: string;
  executeEpoch: number;
  code: string;
  timeoutMs: number;
  startTime: number;
  timeoutTimer: NodeJS.Timeout | null;
  resolve: (response: ExecuteResponse) => void;
  resolved: boolean;
  stderrChunks: string[];
}

interface ExitingWorker {
  process: ChildProcess;
  sessionId: string;
  timer: NodeJS.Timeout;
}

// ─── Supervisor ──────────────────────────────────────────────────────────────

export class ExecutorSupervisor extends EventEmitter {
  private readonly codec = new WorkerIpcCodec();
  private readonly guard: ProcessGuard;
  private readonly ownsGuard: boolean;
  private readonly budget: ResourceBudget;
  private readonly workerScript: string;
  private readonly maxHeapMib: number;
  private readonly maxActive: number;
  private readonly exitGraceMs: number;
  private readonly relayPort: number | undefined;

  private workers = new Map<string, ActiveWorker>();
  private exitingWorkers = new Map<string, ExitingWorker>();
  private workerCounter = 0;
  private closed = false;

  constructor(config: SupervisorConfig = {}) {
    super();
    this.maxActive = config.maxActive ?? 4;
    this.maxHeapMib = config.maxHeapMib ?? 384;
    this.exitGraceMs = config.exitGraceMs ?? 3_000;
    this.relayPort = config.relayPort;
    this.ownsGuard = !config.guard;
    this.guard = config.guard ?? new ProcessGuard({
      maxProcesses: config.maxProcesses,
    });
    this.budget = config.budget ?? new ResourceBudget({
      maxWorkers: config.maxWorkers ?? 10,
      maxActiveWorkers: config.maxActive ?? 4,
      workerHeapMiB: this.maxHeapMib,
      globalBudgetMiB: config.globalBudgetMiB ?? 2048,
      globalQueueLimit: 16,
      idleWorkerMs: config.idleTimeoutMs,
    });

    this.rssLimitKiB = this.maxHeapMib * 1024;

    // Worker script: use .ts when __dirname points at TypeScript sources,
    // .js when running from the compiled dist/ tree.
    if (config.workerScript) {
      this.workerScript = config.workerScript;
    } else {
      const tsPath = path.resolve(__dirname, 'executor-worker.ts');
      const jsPath = path.resolve(__dirname, 'executor-worker.js');
      this.workerScript = fs.existsSync(tsPath) ? tsPath : jsPath;
    }
  }

  /**
   * Execute user code in an isolated child process.
   * Returns a promise that resolves with the execution result.
   */
  async execute(request: ExecuteRequest): Promise<ExecuteResponse> {
    if (this.closed) {
      return {
        requestId: request.requestId,
        success: false,
        error: { code: 'SUPERVISOR_CLOSED', message: 'Supervisor is shut down' },
      };
    }

    if (this.workers.size >= this.maxActive) {
      return {
        requestId: request.requestId,
        success: false,
        error: { code: 'BUSY', message: `All ${this.maxActive} worker slots in use` },
      };
    }

    const workerId = `w-${++this.workerCounter}`;
    const startTime = Date.now();

    if (!this.guard.hasCapacity(workerId)) {
      return {
        requestId: request.requestId,
        success: false,
        error: { code: 'PROCESS_LIMIT', message: 'Process guard capacity reached' },
      };
    }

    const allocated = this.budget.allocateWorker(workerId, request.sessionId, this.maxHeapMib);
    if (!allocated) {
      return {
        requestId: request.requestId,
        success: false,
        error: { code: 'BUDGET_EXCEEDED', message: 'Worker budget exhausted' },
      };
    }

    return new Promise<ExecuteResponse>((resolve) => {
      let child: ChildProcess | null = null;
      let timeoutTimer: NodeJS.Timeout | null = null;
      let registeredInGuard = false;

      const failSpawn = (code: string, message: string) => {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        this.workers.delete(workerId);
        this.rssSamples.delete(workerId);
        this.budget.releaseWorker(workerId);
        if (child?.pid) {
          try { child.kill('SIGKILL'); } catch { /* already dead */ }
        }
        if (registeredInGuard) {
          this.guard.recordExit(workerId, null, 'SIGKILL');
        }
        resolve({
          requestId: request.requestId,
          success: false,
          error: { code, message },
        });
      };

      try {
        // Build env vars for the Worker.
        const workerEnv: Record<string, string> = {
          ...process.env as Record<string, string>,
          WORKER_ID: workerId,
          WORKER_SESSION: request.sessionId,
          WORKER_EPOCH: String(request.executeEpoch),
        };

        // Set relay port so Worker can connect to CDP.
        if (this.relayPort) {
          workerEnv.SSPA_MCP_PORT = String(this.relayPort);
        } else if (process.env.SSPA_MCP_PORT) {
          workerEnv.SSPA_MCP_PORT = process.env.SSPA_MCP_PORT;
        }

        // TypeScript support: add tsx loader for .ts files.
        const isTs = this.workerScript.endsWith('.ts');
        const execArgv = [`--max-old-space-size=${this.maxHeapMib}`];
        if (isTs) {
          execArgv.unshift('--import', 'tsx/esm');
        }

        child = fork(this.workerScript, [], {
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          execArgv,
          env: workerEnv,
          ...(process.platform === 'win32' && { windowsHide: true }),
        } as Parameters<typeof fork>[2]);

        if (!child.pid) {
          failSpawn('SPAWN_FAILED', 'Failed to spawn worker process');
          return;
        }

        this.guard.register(workerId, child.pid);
        registeredInGuard = true;
        this.guard.markRunning(workerId);

        timeoutTimer = setTimeout(() => {
          this.killWorker(workerId, 'timeout');
        }, request.timeoutMs + 5000);

        const worker: ActiveWorker = {
          id: workerId,
          process: child,
          sessionId: request.sessionId,
          requestId: request.requestId,
          executeEpoch: request.executeEpoch,
          code: request.code,
          timeoutMs: request.timeoutMs,
          startTime,
          timeoutTimer,
          resolve,
          resolved: false,
          stderrChunks: [],
        };

        this.workers.set(workerId, worker);

        child.stderr?.on('data', (chunk: Buffer) => {
          worker.stderrChunks.push(chunk.toString());
        });
        child.stdout?.on('data', (chunk: Buffer) => {
          this.emit('workerLog', workerId, 'stdout', chunk.toString().trimEnd());
        });

        child.on('message', (raw) => {
          try {
            const msg = this.codec.decode(raw as string);
            if (!msg) return;
            this.handleWorkerMessage(workerId, msg);
          } catch { /* ignore malformed messages */ }
        });

        child.on('exit', (code, signal) => {
          this.handleWorkerExit(workerId, code, signal);
        });

        child.on('error', (err) => {
          this.handleWorkerError(workerId, err);
        });

        // Send init message with tab info.
        const initMsg: WorkerMessage = {
          kind: 'init',
          id: `init-${workerId}`,
          sessionId: request.sessionId,
          executeEpoch: request.executeEpoch,
          payload: {
            sessionId: request.sessionId,
            executeEpoch: request.executeEpoch,
            state: request.state,
            stateRevision: request.stateRevision,
            config: {},
            targetInfo: request.tabInfo
              ? { tabId: request.tabInfo.tabId, targetId: request.tabInfo.targetId ?? '', url: request.tabInfo.url ?? '' }
              : { tabId: 0, targetId: '', url: '' },
          } satisfies InitPayload,
        };

        child.send(this.codec.encode(initMsg));
      } catch (err: any) {
        failSpawn('SPAWN_FAILED', err?.message ?? String(err));
      }
    });
  }

  private handleWorkerMessage(workerId: string, msg: WorkerMessage): void {
    const worker = this.workers.get(workerId);
    if (!worker) return;

    switch (msg.kind) {
      case 'ready': {
        // Worker initialized — send execute command with actual code.
        const execMsg: WorkerMessage = {
          kind: 'execute',
          id: worker.requestId,
          sessionId: worker.sessionId,
          executeEpoch: worker.executeEpoch,
          payload: {
            code: worker.code,
            timeoutMs: worker.timeoutMs,
            requestId: worker.requestId,
          } satisfies ExecutePayload,
        };
        worker.process.send(this.codec.encode(execMsg));
        break;
      }

      case 'result': {
        const result = msg.payload as ResultPayload;
        this.resolveWorker(workerId, {
          requestId: result.requestId,
          success: result.success,
          value: result.value,
          error: result.error,
          stateCandidate: result.stateCandidate,
          stateRevision: result.stateRevision,
          workerPid: worker.process.pid ?? undefined,
          durationMs: Date.now() - worker.startTime,
        });
        break;
      }

      case 'log': {
        const payload = msg.payload as { level: string; message: string };
        this.emit('workerLog', workerId, payload.level, payload.message);
        break;
      }

      case 'error': {
        const payload = msg.payload as { code: string; message: string };
        this.resolveWorker(workerId, {
          requestId: worker.requestId,
          success: false,
          error: { code: payload.code, message: payload.message },
          workerPid: worker.process.pid ?? undefined,
          durationMs: Date.now() - worker.startTime,
        });
        break;
      }

      case 'heartbeat':
        break;

      default:
        break;
    }
  }

  private handleWorkerExit(workerId: string, code: number | null, signal: string | null): void {
    const exiting = this.exitingWorkers.get(workerId);
    if (exiting) {
      clearTimeout(exiting.timer);
      this.exitingWorkers.delete(workerId);
    }
    this.rssSamples.delete(workerId);

    // Always record exit in ProcessGuard — resolveWorker removes the active
    // map entry when the IPC result arrives, before the child finishes exiting.
    this.guard.recordExit(workerId, code, signal);

    const worker = this.workers.get(workerId);
    if (!worker || worker.resolved) return;

    const stderr = worker.stderrChunks.join('').trim();
    const detail = stderr ? `\n--- stderr ---\n${stderr.slice(0, 2000)}` : '';
    this.resolveWorker(workerId, {
      requestId: worker.requestId,
      success: false,
      error: {
        code: signal ? 'WORKER_KILLED' : 'WORKER_CRASHED',
        message: `Worker exited with code=${code}, signal=${signal}${detail}`,
      },
      workerPid: worker.process.pid ?? undefined,
      durationMs: Date.now() - worker.startTime,
    }, true);
  }

  private handleWorkerError(workerId: string, err: Error): void {
    const worker = this.workers.get(workerId);
    if (!worker || worker.resolved) return;

    this.resolveWorker(workerId, {
      requestId: worker.requestId,
      success: false,
      error: { code: 'WORKER_ERROR', message: err.message },
      workerPid: worker.process.pid ?? undefined,
      durationMs: Date.now() - worker.startTime,
    });
  }

  private resolveWorker(workerId: string, response: ExecuteResponse, alreadyExited = false): void {
    const worker = this.workers.get(workerId);
    if (!worker || worker.resolved) return;

    worker.resolved = true;
    if (worker.timeoutTimer) clearTimeout(worker.timeoutTimer);
    this.workers.delete(workerId);
    this.rssSamples.delete(workerId);
    this.budget.releaseWorker(workerId);

    if (!alreadyExited && worker.process.exitCode === null && worker.process.signalCode === null) {
      this.guard.initiateShutdown(workerId);
      const timer = setTimeout(() => {
        try { worker.process.kill('SIGKILL'); } catch { /* already dead */ }
      }, this.exitGraceMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.exitingWorkers.set(workerId, {
        process: worker.process,
        sessionId: worker.sessionId,
        timer,
      });
    }

    worker.resolve(response);
  }

  private killWorker(workerId: string, reason: string): void {
    const worker = this.workers.get(workerId);
    if (!worker) return;

    this.emit('workerKill', workerId, reason);

    try {
      worker.process.kill('SIGKILL');
    } catch { /* already dead */ }
  }

  /**
   * Cancel and terminate all in-flight or exiting workers belonging to a session.
   * Returns the number of active workers cancelled.
   */
  cancelSession(sessionId: string): number {
    let cancelled = 0;
    for (const [id, worker] of [...this.workers.entries()]) {
      if (worker.sessionId !== sessionId) continue;
      cancelled++;
      this.emit('workerKill', id, 'session-reset');
      this.resolveWorker(id, {
        requestId: worker.requestId,
        success: false,
        error: { code: 'SESSION_RESET', message: 'Session was reset during execution' },
        workerPid: worker.process.pid ?? undefined,
        durationMs: Date.now() - worker.startTime,
      });
      try { worker.process.kill('SIGKILL'); } catch { /* already dead */ }
    }
    for (const [, exiting] of [...this.exitingWorkers.entries()]) {
      if (exiting.sessionId !== sessionId) continue;
      try { exiting.process.kill('SIGKILL'); } catch { /* already dead */ }
    }
    return cancelled;
  }

  /**
   * Shut down the supervisor, killing all active and exiting workers.
   */
  async close(): Promise<void> {
    this.closed = true;
    this.stopMonitoring();
    for (const [id, worker] of [...this.workers.entries()]) {
      this.resolveWorker(id, {
        requestId: worker.requestId,
        success: false,
        error: { code: 'SUPERVISOR_CLOSED', message: 'Supervisor is shut down' },
        workerPid: worker.process.pid ?? undefined,
        durationMs: Date.now() - worker.startTime,
      });
      try { worker.process.kill('SIGKILL'); } catch { /* ok */ }
    }
    for (const [id, exiting] of [...this.exitingWorkers.entries()]) {
      clearTimeout(exiting.timer);
      try { exiting.process.kill('SIGKILL'); } catch { /* ok */ }
      this.exitingWorkers.delete(id);
    }
    this.workers.clear();
    this.rssSamples.clear();
    if (this.ownsGuard) {
      this.guard.dispose();
    }
  }

  // ─── Resource Monitoring (§16.6) ────────────────────────────────────

  private monitorInterval: ReturnType<typeof setInterval> | null = null;
  private rssSamples = new Map<string, { rssKiB: number; sampledAt: number }>();
  private readonly rssLimitKiB: number;

  /**
   * Start periodic RSS/resource monitoring of worker processes.
   * Samples every intervalMs (default 500ms per §16.6: 250-500ms).
   */
  startMonitoring(intervalMs = 500): void {
    if (this.monitorInterval) return;
    this.monitorInterval = setInterval(() => this.sampleWorkerResources(), intervalMs);
    // Unref so it doesn't keep the process alive.
    if (this.monitorInterval.unref) this.monitorInterval.unref();
  }

  stopMonitoring(): void {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
  }

  private sampleWorkerResources(): void {
    for (const [id, worker] of this.workers) {
      const pid = worker.process.pid;
      if (!pid) continue;

      try {
        // On Node.js, we can read /proc/PID/status on Linux or use
        // process.memoryUsage() for the current process. For child
        // processes, we sample via IPC heartbeat response or OS APIs.
        // For now, track the worker's elapsed time and emit if over limit.
        const runningMs = Date.now() - worker.startTime;
        const sample = { rssKiB: 0, sampledAt: Date.now() };

        // Try to read the child's memory via platform API.
        // Windows: not easily available without native addon.
        // We track time-based resource limits as a practical alternative.
        this.rssSamples.set(id, sample);

        // Time-based kill: if worker exceeds its timeout + grace, kill it.
        if (runningMs > worker.timeoutMs + 10000) {
          this.emit('resourceViolation', id, 'time', runningMs);
          this.killWorker(id, 'resource-time-exceeded');
        }
      } catch { /* ignore sampling errors */ }
    }
  }

  getResourceSamples(): Map<string, { rssKiB: number; sampledAt: number }> {
    return new Map(this.rssSamples);
  }

  // ─── Diagnostics ───────────────────────────────────────────────────

  diagnostics(): Record<string, unknown> {
    return {
      activeWorkers: this.workers.size,
      exitingWorkers: this.exitingWorkers.size,
      maxActive: this.maxActive,
      totalSpawned: this.workerCounter,
      closed: this.closed,
      monitoring: this.monitorInterval !== null,
      guard: this.guard.diagnostics(),
      budget: this.budget.snapshot(),
      workers: Array.from(this.workers.values()).map(w => ({
        id: w.id,
        pid: w.process.pid,
        sessionId: w.sessionId,
        requestId: w.requestId,
        runningMs: Date.now() - w.startTime,
        rssSample: this.rssSamples.get(w.id),
      })),
    };
  }
}
