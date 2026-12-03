# spawriter VM Globals & Common Operations

The globals and operations below are available inside MCP `execute` and CLI `spawriter -e`.

## VM Globals

| Global | Description |
|--------|-------------|
| `page`, `context`, `browser` | Playwright core objects |
| `state` | Persistent state across execute calls and tab switches |
| `navigate(url)` | Navigate to a URL |
| `ensureFreshRender()` | Reload with fresh cache |
| `screenshot()` | Capture a screenshot |
| `screenshotWithLabels()` | Capture a screenshot with numbered interactive labels |
| `snapshot()` / `accessibilitySnapshot()` | Read the accessibility tree |
| `interact(ref, action, value?)` | Interact using a ref populated by `snapshot()` |
| `refToLocator(ref)` | Resolve locator information for a ref |
| `consoleLogs(options?)` | Read captured console logs |
| `getLatestLogs()` | Read persistent browser console logs |
| `clearAllLogs()` | Clear console logs |
| `networkLog(options?)` | Read captured network requests |
| `networkDetail(requestId)` | Read request and response details |
| `clearNetworkLog()` | Clear the network log |
| `networkIntercept` | Enable, add, list, remove, and disable mock rules |
| `dbg` | Enable and control the debugger |
| `editor(action, opts?)` | List, read, search, and edit loaded source |
| `browserFetch(url, opts?)` | Fetch using the browser context and user cookies |
| `storage(action, opts?)` | Manage cookies and origin-scoped storage |
| `emulation(action, opts?)` | Control device, network, timezone, and geolocation |
| `performance(action?)` | Read performance metrics |
| `cssInspect(selector, props?)` | Read computed CSS styles |
| `pageContent(action, opts?)` | Read text, HTML, metadata, or search the DOM |
| `getPageMarkdown(opts?)` | Extract the main article content as Markdown (Readability); diffs since last call, supports `search` |
| `getCleanHTML(opts?)` | Deeply cleaned LLM-friendly HTML of the page or a `selector` subtree; diffs since last call |
| `waitForPageLoad(opts?)` | Wait until the page truly settles: readyState complete + no meaningful pending requests (SPA-aware) |
| `getReactSource(target)` | React component name + source file:line for a snapshot ref or CSS selector |
| `getReactComponentInfo(target)` | React component props + component hierarchy for a snapshot ref or CSS selector |
| `singleSpa` | Manage single-spa applications and overrides |
| `clearCacheAndReload(opts?)` | Reload the tab (use `{ clear: "cache" }` for HTTP cache bypass) |
| `getCDPSession()` | Access the raw CDP session when supported |
| `resetPlaywright()` | Reset the Playwright connection |
| `require(module)` | Import an allowlisted sandbox module |
| `import` | Dynamically import an ES module |

## Common Operations

The JavaScript below can be passed directly to MCP `execute`. For CLI, wrap it as `spawriter -s <id> -e '<code>'`.

### Navigation and Inspection

```javascript
await navigate("https://example.com")
await snapshot()
await screenshot()
await screenshotWithLabels()
await ensureFreshRender()
```

### Interaction

Always call `snapshot()` before `interact()` because it populates the ref cache.

```javascript
const tree = await snapshot()
await interact(0, "click")
refToLocator(0)
```

### Console and Network

```javascript
consoleLogs({ level: "error" })
networkLog({ status_filter: "error" })
await networkDetail("req-123")
```

### Single-spa

MCP should prefer the dedicated `single_spa` tool for status and lifecycle operations. The equivalent execute globals are shown below.

Use overrides to replace one microfrontend's module URL while keeping it inside the real host application. After setting an override, reload and verify the complete integrated experience, including layout, navigation, shared dependencies, and interactions with surrounding microfrontends.

```javascript
await singleSpa.status()
await singleSpa.override("set", "@org/navbar", "http://localhost:8080/main.js")
await singleSpa.override("remove", "@org/navbar")
await ensureFreshRender()
await singleSpa.mount("@org/settings")
await singleSpa.unmount("@org/settings")
```

Use `singleSpa.override("remove", appName)` to remove one override, then call `ensureFreshRender()`. Use `reset_all` only when every override should be removed. The `set` and `enable` actions already reload on success.

### Network Mocking

```javascript
await networkIntercept.enable()
await networkIntercept.addRule({
  url_pattern: "**/api/users",
  mock_status: 200,
  mock_body: JSON.stringify([{ id: 1 }])
})
await networkIntercept.listRules()
await networkIntercept.disable()
```

Mock rules persist. Always call `networkIntercept.disable()` when finished.

### Storage and Cache

The no-argument `clearCacheAndReload()` performs an ordinary reload. Only `clear: "cache"` requests HTTP cache bypass. Legacy storage lists and `all` raise an error before reload. Use `storage("clear_storage", { storage_types })` only to intentionally erase whole stores, which may sign users out.

```javascript
await storage("get_cookies")
await storage("get_local_storage")
await clearCacheAndReload({ clear: "cache" })
```

All clearing is origin-scoped and enforced: browser-wide clears (`context.clearCookies()`, CDP `Network.clearBrowserCookies`/`Network.clearBrowserCache`/`Storage.clearCookies`, cross-origin `Storage.clearDataForOrigin`) are blocked by the relay and extension, and `origin` overrides are rejected — clearing always targets the current page origin.

### Debugger and Source Inspection

```javascript
await dbg.enable()
await dbg.listScripts()
await dbg.setBreakpoint("https://example.com/app.js", 42)
await dbg.resume()
await dbg.disable()

await editor("list_sources")
await editor("get_source", { scriptId: "123", startLine: 1, endLine: 50 })
await editor("search", { query: "handleClick" })
```

### CSS, Content, and Performance

```javascript
await cssInspect(".header", ["color", "font-size"])
await pageContent("get_text")
await pageContent("get_metadata")
await pageContent("search_dom", { query: "button" })
await performance("get_web_vitals")
await performance("get_metrics")
```

### LLM-Friendly Content Extraction

`getPageMarkdown()` extracts the main article content (Readability, like Firefox Reader View); `getCleanHTML()` returns deeply cleaned HTML of the page or a subtree. Both return a diff on repeated calls by default (`showDiffSinceLastCall: false` for full content) and accept `search` to filter for matching lines with context.

```javascript
await getPageMarkdown()
await getPageMarkdown({ search: "pricing" })
await getCleanHTML()
await getCleanHTML({ selector: "#main", includeStyles: false })
await getCleanHTML({ search: /aria-label/ })
```

### Smart Page-Load Waiting

`waitForPageLoad()` waits until the page truly settles: `document.readyState === "complete"` and no meaningful pending network requests (ad/analytics beacons and stuck requests are ignored). Use it after navigation or actions that trigger SPA data loading.

```javascript
await navigate("https://example.com")
await waitForPageLoad()
await waitForPageLoad({ timeout: 10000 })
```

### React Component Inspection

Map a DOM element to the React component that rendered it. The target is a snapshot ref number (run `snapshot()` first) or a CSS selector. Source `file:line` requires a dev build of React.

```javascript
await snapshot()
await getReactSource(5)                      // { componentName, fileName, lineNumber, columnNumber }
await getReactSource(".nav-item")
await getReactComponentInfo(5)               // + props and component hierarchy
```
