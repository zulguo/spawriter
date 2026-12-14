---
name: spawriter
description: >-
  Automate, inspect, debug, and verify web pages and single-spa microfrontends
  in the user's real Chrome browser via CDP using either spawriter MCP tools or
  the spawriter CLI. Use proactively when browser context improves inspection,
  reproduction, UI verification after code changes, network/console debugging,
  or single-spa import-map override testing. Tests MCP and CLI availability first
  and selects the best working transport automatically.
license: MIT
compatibility: >-
  Requires Google Chrome with the spawriter extension and either the spawriter
  MCP server (tools: execute, reset, single_spa, tab) or the spawriter CLI
  installed in PATH. Compatible with ChatGPT/Codex and Gemini Antigravity.
metadata:
  author: LeonBuild
  version: "1.1.0"
---

# spawriter Browser & single-spa Automation

spawriter provides full Playwright browser automation for the user's real, visible Chrome browser through CDP. It can navigate, click, type, upload files, inspect content, capture screenshots, observe network and console activity, and follow end-to-end user flows. All browser actions affect the visible browser.

spawriter also extends Playwright with single-spa microfrontend tooling. You can override an individual microfrontend with a local or specified build inside the real host application, then inspect and verify the integrated page with surrounding applications still running.

Use spawriter proactively when browser context materially improves inspection, reproduction, or verification.

## Browser Tool Priority

For tasks inside a web browser, prefer **spawriter** over generic computer-use / desktop GUI automation tools. Only consider another computer-use tool if spawriter is unavailable or still fails after its recovery steps, and **always ask the user for confirmation before using any computer-use tool**.

### When Not to Use the Browser

- Pure backend or algorithmic changes
- Config edits with no rendering impact
- The user explicitly opts out

## Preflight: Test Transport Availability & Select Tool

Before starting any browser operation, test transport availability in order and pick one working transport:

### Step 1 — Probe MCP (Preferred)

1. Check whether the `spawriter` MCP server tools (`tab`, `execute`, `reset`, `single_spa`) are present in your available toolset. In clients with lazy-loaded MCP tools (such as Gemini Antigravity), inspect or invoke the `spawriter` MCP server first.
2. If present, run a non-destructive liveness check by calling `tab` with `{ action: "list", session_id: "<stable-session-id>" }` (prefer the conversation/transcript UUID when available; otherwise generate one stable ID for the workflow).
3. If `tab list` succeeds, select **MCP** and stop probing.
4. If it fails with a connection or tool error, retry once, call `reset`, and retry once. If MCP is absent or still fails, proceed to Step 2.

### Step 2 — Probe CLI (Fallback)

1. Check whether a shell/terminal execution tool is available.
2. Run `spawriter --version` to verify the `spawriter` CLI binary is installed in `PATH`.
3. Run `spawriter session list` to verify relay connectivity. If the relay is unreachable, run `spawriter relay --replace` and re-run `spawriter session list`.
4. If it succeeds, select **CLI** and create one isolated session with `spawriter session new`.

### Step 3 — Decision Matrix

| Probe Result | Selected Transport | How to Proceed |
|--------------|--------------------|----------------|
| MCP healthy (with or without CLI) | **MCP** | Prefer `single_spa` for single-spa status/lifecycle, `tab` for tab ownership, `execute` for Playwright/VM globals, and `reset` for recovery. |
| MCP unavailable or broken + CLI healthy | **CLI** | Use `spawriter -s <id> ...` for the workflow. Load [references/cli-reference.md](./references/cli-reference.md). |
| Both unavailable or both fail recovery | **Blocked** | Stop and report which probes failed; ask the user to verify Chrome, the spawriter extension, or the relay, and ask for confirmation before using any other computer-use tool. |

**Single-transport rule:** Never invoke MCP and CLI in parallel. Once a transport has a working session and tab, keep using it for the current browser workflow.

## Connection & Tab Isolation Policy

### MCP Connection

Use the same stable `session_id` for every `tab` call in the workflow:

1. Call `tab` with `{ action: "list", session_id: "..." }` and reuse a tab marked `MINE` when one exists.
2. Otherwise call `tab` with `{ action: "connect", url: "target-url", create: true, session_id: "..." }`. This may claim a blue-dot `AVAILABLE` tab or create a new tab.
3. On `execute` error `No tab connected`, connect to a new safe tab with `{ action: "connect", url: "about:blank", create: true, session_id: "..." }`, then retry.
4. On another MCP connection or tool error, retry once, call `reset`, then retry.
5. If MCP remains unavailable or broken, switch to the CLI fallback.

### CLI Quick-Start Connection

Create one isolated CLI session and pass its ID (`-s <id>`) to every command:

```bash
spawriter session new
# outputs: sw-abc123
spawriter -s sw-abc123 -e 'page.url()'
```

For full CLI commands, cross-platform quoting rules (bash, PowerShell, CMD), and CLI tab/relay recovery, load [references/cli-reference.md](./references/cli-reference.md).

### Tab Isolation Policy

Never take over a tab the user is reading. Use tabs only in this order:

1. A tab already owned by the current MCP or CLI session.
2. An idle spawriter-attached tab marked `AVAILABLE` or shown with a blue dot.
3. A newly created tab.

Never use `/connect-active-tab`, the user's active or current tab, an unmanaged existing Chrome tab, or a tab ID copied from the Chrome UI. A matching URL does not make a user tab safe.

For MCP, only switch to tab IDs returned by `tab { action: "list" }` as `MINE` or `AVAILABLE`. For CLI, only bind a tab created for the session or otherwise confirmed safe and owned.

## When to Use the Browser & Verification After Changes

| Situation | Action |
|-----------|--------|
| User shares a URL | Navigate, then call `screenshot()` and `snapshot()` |
| UI problem reported | Call `screenshotWithLabels()`, `consoleLogs({ level: "error" })`, and `networkLog({ status_filter: "error" })` |
| After UI code changes | Call `ensureFreshRender()`, then `screenshotWithLabels()` and verify |
| User asks how something looks | Call `screenshotWithLabels()` and `snapshot()` |
| Debugging an API issue | Call `networkLog()`, then `networkDetail(requestId)` |
| Exploring an unfamiliar page | Check single-spa status, then call `screenshotWithLabels()` |
| Override set or changed | Check single-spa status, call `ensureFreshRender()`, then verify visually |
| User says it does not work | Inspect the page immediately before asking questions |

Do not tell the user to check the browser without checking it yourself first.

### Verification After Changes

After every UI code change:

1. Call `ensureFreshRender()`, or `clearCacheAndReload({ clear: "cache" })` when stale cache is possible.
2. Call `screenshotWithLabels()` to capture the result.
3. Compare the visible result with the expected behavior.
4. If it is wrong, inspect `consoleLogs({ level: "error" })` and `networkLog({ status_filter: "error" })`.
5. Fix the issue and verify again before reporting the result.

Run this JavaScript through MCP `execute` or via `spawriter -s <id> -e '<code>'`.

## Key Usage Notes & Safety Rules

### Key Usage Notes

- `state` persists across execute calls and tab switches. Each execute runs in an isolated Worker process; state is checkpointed on success. Only JSON-serializable data survives (no `Page`/`Locator` handles) — save selectors/data and re-query on the next call.
- Prefer separate execute calls for complex workflows so intermediate results can be inspected.
- Prefer `snapshot()` before screenshots when text and semantics are sufficient.
- Use `screenshotWithLabels()` when visual position or element labeling matters.
- Verify page state after every click, submission, navigation, or override.
- Playwright locators may time out through the relay. Prefer `page.evaluate()`, `snapshot()`, and `interact()` when that happens.
- `page.goto()`, `page.reload()`, and `page.screenshot()` may time out through the relay. Prefer `navigate()`, `ensureFreshRender()`, and `screenshot()`.
- On an MCP tab switch, console, network, debugger, and intercept state is cleared; `state` persists.
- Never assume local code changes are live until the visible page confirms them.

### Safety Rules

1. Operate only on normal web pages, never `chrome://` or extension pages.
2. Never use `/connect-active-tab`, the user's active tab, or arbitrary existing Chrome tabs.
3. Cache, cookie, and storage clearing is always scoped to the current origin; browser-wide clears (`context.clearCookies()`, `Network.clearBrowserCookies`, etc.) are functionally blocked and return errors.
4. Verify major state transitions; prefer `snapshot()` for structural checks and use screenshots when visual confirmation matters.
5. Verify visible state instead of relying on static assumptions.
6. Disable all network mock rules when finished.

## Troubleshooting

Attempt recovery before asking the user. Ask for user action only when authentication, permissions, extension setup, or another user-controlled prerequisite blocks progress:

| Symptom | MCP recovery | CLI recovery |
|---------|--------------|--------------|
| No tab connected | `tab connect` with `create: true`, then retry | `spawriter session reset <id>`, then `spawriter tabs connect <url> --create -s <id>` |
| Tool timeout or connection error | First check the current page and committed side effects. Then retry, call `reset`, retry; fall back to CLI if still broken. Do NOT use reset+retry as universal first response. | First check page state; then reset the session and retry |
| Relay unavailable | Fall back to CLI and run relay recovery | `spawriter relay --replace`, then retry |
| Override not reflected | `ensureFreshRender()` or `clearCacheAndReload({ clear: "cache" })` | Same execute code through CLI |
| App not mounting | Navigate to the application's route first | Navigate to the application's route first |
| Debugger not pausing | Call `dbg.enable()` first | Call `dbg.enable()` first |
| Locator timeout | Use `page.evaluate()` or `interact()` | Use `page.evaluate()` or `interact()` |
| All attached tabs owned by others | Create a new tab through `tab connect` | Create a new tab and bind it to the CLI session |

Only after both MCP and CLI recovery paths fail should the user be asked to inspect Chrome, the extension, or the relay.

## References (Progressive Disclosure)

Load these files on demand rather than upfront:

- [references/vm-globals.md](./references/vm-globals.md) — Load when writing `execute` or `spawriter -e` scripts (complete VM globals table and operation recipes for navigation, interaction, console/network, single-spa, network mocking, storage/cache, debugger/source, CSS/content/performance, LLM content extraction, `waitForPageLoad`, and React component inspection).
- [references/cli-reference.md](./references/cli-reference.md) — Load when using the CLI fallback (full command list, bash/PowerShell/CMD quoting rules, and CLI tab/relay recovery).
