/**
 * End-to-end test: Supervisor spawns a real Worker child process,
 * Worker runs code via vm.createContext, and returns result via IPC.
 * Tests the full IPC pipeline without requiring Chrome.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ExecutorSupervisor } from './executor-supervisor.js';
import { ProcessGuard } from './process-guard.js';
import { ResourceBudget } from './resource-budget.js';

async function waitUntil(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('Executor E2E (real child process)', () => {
  it('spawns a Worker and executes basic code', async () => {
    const sup = new ExecutorSupervisor({
      maxActive: 2,
      maxHeapMib: 128,
    });

    try {
      const result = await sup.execute({
        sessionId: 'sw-e2etest1',
        code: 'return 2 + 3;',
        timeoutMs: 15000,
        requestId: 'e2e-1',
        executeEpoch: 1,
        state: {},
        stateRevision: 0,
      });

      assert.equal(result.requestId, 'e2e-1');
      assert.equal(result.success, true);
      assert.equal(result.value, 5);
      assert(typeof result.workerPid === 'number');
      assert(typeof result.durationMs === 'number');
      assert(result.durationMs > 0);
    } finally {
      await sup.close();
    }
  });

  it('transfers state through Worker', async () => {
    const sup = new ExecutorSupervisor({ maxActive: 2 });

    try {
      const result = await sup.execute({
        sessionId: 'sw-e2etest2',
        code: 'state.count = (state.count || 0) + 1; return state.count;',
        timeoutMs: 15000,
        requestId: 'e2e-2',
        executeEpoch: 1,
        state: { count: 10 },
        stateRevision: 1,
      });

      assert.equal(result.success, true);
      assert.equal(result.value, 11);
      assert.equal((result.stateCandidate as any)?.count, 11);
      assert.equal(result.stateRevision, 2);
    } finally {
      await sup.close();
    }
  });

  it('handles errors from Worker', async () => {
    const sup = new ExecutorSupervisor({ maxActive: 2 });

    try {
      const result = await sup.execute({
        sessionId: 'sw-e2etest3',
        code: 'throw new Error("boom");',
        timeoutMs: 15000,
        requestId: 'e2e-3',
        executeEpoch: 1,
        state: {},
        stateRevision: 0,
      });

      assert.equal(result.success, false);
      assert(result.error?.message.includes('boom'));
    } finally {
      await sup.close();
    }
  });

  it('reports worker PID and duration', async () => {
    const sup = new ExecutorSupervisor({ maxActive: 2 });

    try {
      const result = await sup.execute({
        sessionId: 'sw-e2etest4',
        code: 'return "hello";',
        timeoutMs: 15000,
        requestId: 'e2e-4',
        executeEpoch: 1,
        state: {},
        stateRevision: 0,
      });

      assert.equal(result.success, true);
      assert(result.workerPid! > 0, 'Worker PID should be a positive number');
      assert(result.durationMs! >= 0, 'Duration should be non-negative');
    } finally {
      await sup.close();
    }
  });

  it('handles concurrent executions', async () => {
    const sup = new ExecutorSupervisor({ maxActive: 3 });

    try {
      const results = await Promise.all([
        sup.execute({
          sessionId: 'sw-e2econc1',
          code: 'return "a";',
          timeoutMs: 15000,
          requestId: 'conc-1',
          executeEpoch: 1,
          state: {},
          stateRevision: 0,
        }),
        sup.execute({
          sessionId: 'sw-e2econc2',
          code: 'return "b";',
          timeoutMs: 15000,
          requestId: 'conc-2',
          executeEpoch: 2,
          state: {},
          stateRevision: 0,
        }),
      ]);

      assert.equal(results[0].success, true);
      assert.equal(results[0].value, 'a');
      assert.equal(results[1].success, true);
      assert.equal(results[1].value, 'b');

      // Different PIDs — truly separate processes.
      assert.notEqual(results[0].workerPid, results[1].workerPid);
    } finally {
      await sup.close();
    }
  });

  it('survives 25 consecutive executions without ProcessGuard or budget leaks (regression)', async () => {
    const guard = new ProcessGuard({ maxProcesses: 20 });
    const budget = new ResourceBudget({ maxWorkers: 10, maxActiveWorkers: 4 });
    const sup = new ExecutorSupervisor({
      maxActive: 4,
      maxHeapMib: 128,
      guard,
      budget,
    });

    try {
      const totalRuns = 25;
      for (let i = 0; i < totalRuns; i++) {
        const res = await sup.execute({
          sessionId: 'sw-seq-25',
          code: `return ${i} + 1;`,
          timeoutMs: 15000,
          requestId: `seq-${i}`,
          executeEpoch: i + 1,
          state: {},
          stateRevision: i,
        });
        assert.equal(res.success, true, `run #${i + 1} failed: ${res.error?.code} ${res.error?.message}`);
        assert.equal(res.value, i + 1);
      }

      // Wait for the final one-shot worker process to finish exiting.
      await waitUntil(() => {
        const g = guard.diagnostics();
        const d = sup.diagnostics() as { exitingWorkers: number };
        return g.alive === 0 && g.stopping === 0 && d.exitingWorkers === 0;
      });

      const diag = sup.diagnostics() as {
        activeWorkers: number;
        exitingWorkers: number;
        totalSpawned: number;
        guard: { total: number; alive: number; stopping: number; stopped: number; crashed: number };
        budget: { workers: { total: number; active: number } };
      };
      assert.equal(diag.totalSpawned, totalRuns);
      assert.equal(diag.activeWorkers, 0);
      assert.equal(diag.exitingWorkers, 0);
      assert.equal(diag.budget.workers.total, 0);
      assert.equal(diag.budget.workers.active, 0);
      assert.equal(diag.guard.alive, 0);
      assert.equal(diag.guard.stopping, 0);
      assert.equal(diag.guard.crashed, 0);
      assert(diag.guard.total <= 20, `expected guard.total <= 20, got ${diag.guard.total}`);
      assert.equal(diag.guard.stopped, diag.guard.total);
      assert.equal(sup.getResourceSamples().size, 0);
    } finally {
      await sup.close();
      guard.dispose();
    }
  });

  it('cancelSession kills only the target session worker and releases budget', async () => {
    const guard = new ProcessGuard({ maxProcesses: 10 });
    const budget = new ResourceBudget({ maxWorkers: 10, maxActiveWorkers: 4 });
    const sup = new ExecutorSupervisor({ maxActive: 4, maxHeapMib: 128, guard, budget });

    try {
      const stuckPromise = sup.execute({
        sessionId: 'sw-cancel-target',
        code: 'await new Promise((r) => setTimeout(r, 10000)); return "never";',
        timeoutMs: 15000,
        requestId: 'cancel-1',
        executeEpoch: 1,
        state: {},
        stateRevision: 0,
      });

      const healthyPromise = sup.execute({
        sessionId: 'sw-cancel-other',
        code: 'await new Promise((r) => setTimeout(r, 250)); return "ok";',
        timeoutMs: 15000,
        requestId: 'cancel-2',
        executeEpoch: 2,
        state: {},
        stateRevision: 0,
      });

      await waitUntil(() => (sup.diagnostics() as { activeWorkers: number }).activeWorkers === 2);

      const cancelled = sup.cancelSession('sw-cancel-target');
      assert.equal(cancelled, 1);

      const [stuckRes, healthyRes] = await Promise.all([stuckPromise, healthyPromise]);
      assert.equal(stuckRes.success, false);
      assert.equal(stuckRes.error?.code, 'SESSION_RESET');
      assert.equal(healthyRes.success, true);
      assert.equal(healthyRes.value, 'ok');

      await waitUntil(() => guard.diagnostics().alive === 0 && guard.diagnostics().stopping === 0);
      assert.equal(budget.snapshot().workers.total, 0);
      assert.equal(guard.diagnostics().alive, 0);
    } finally {
      await sup.close();
      guard.dispose();
    }
  });
});
