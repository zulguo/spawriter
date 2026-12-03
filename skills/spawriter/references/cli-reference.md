# spawriter CLI Reference

Use the `spawriter` CLI when MCP is unavailable or remains broken after retry and `reset`.

## Session Creation & Execution

Create one isolated CLI session and pass its ID to every execute command:

```bash
spawriter session new
# outputs: sw-abc123
spawriter -s sw-abc123 -e 'page.url()'
```

### Cross-Platform Shell Quoting Rules

- **Bash / zsh**: Always wrap `-e` code in single quotes (`'...'`) so the shell does not interpret `$`, backticks, or other JavaScript syntax. Use double quotes or template literals for strings inside the JavaScript code.
- **Windows**: Prefer stdin (`-e -`) or a file (`-f <path>`) instead of inline `-e`.
- **PowerShell**: Single-quoted pipeline input preserves inner double quotes without backslash escaping (e.g., `'await navigate("https://example.com")' | spawriter -s sw-abc123 -e -`).
- **CMD**: Prefer `-f <path>` to avoid quoting and pipe-escaping issues.

## CLI Commands

```bash
spawriter session new
spawriter session list
spawriter session reset <id>
spawriter session delete <id>
spawriter session bind <tabId> -s <id>
spawriter tabs list -s <id>                       # tabs with MINE/AVAILABLE/OWNED status
spawriter tabs connect <url> --create -s <id>     # connect + claim (like MCP tab connect)
spawriter tabs release [tabId] -s <id>            # release one or all owned tabs
spawriter -s <id> -e '<code>'
spawriter -s <id> -e -                  # code from stdin
spawriter -s <id> -f <path>             # code from a file
spawriter relay
spawriter relay --replace
spawriter logfile
```

## CLI Connection & Recovery

On the first `-e` call, spawriter safely auto-acquires an owned session tab, a blue-dot idle attached tab, or a newly created inactive tab.

If `No tab connected to this session` occurs:

1. Run `spawriter session reset <id>`.
2. If it still fails, connect and claim a new tab:

   ```bash
   spawriter tabs connect about:blank --force-create -s <id>
   ```

3. Use the target URL instead of `about:blank` when it is already known.
4. If the relay is unavailable, run `spawriter relay --replace` and retry.

## CLI Verification Example

```bash
spawriter -s <id> -e 'await ensureFreshRender()'
spawriter -s <id> -e 'await screenshotWithLabels()'
spawriter -s <id> -e 'consoleLogs({ level: "error" })'
spawriter -s <id> -e 'networkLog({ status_filter: "error" })'
```
