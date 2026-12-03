# spawriter Agent Skills Distribution Guide

This directory contains `spawriter` packaged as a standard [Agent Skills](https://agentskills.io/home) skill (`SKILL.md` + `references/`), compatible with **Antigravity**, **Gemini CLI**, **Codex**, **ChatGPT Web**, and **Gemini Web**.

## Directory Structure

```text
skills/
├── README.md
└── spawriter/
    ├── SKILL.md
    └── references/
        ├── cli-reference.md
        └── vm-globals.md
```

## Local Client Paths (Global & Project Scope)

| Client | Global (User) Skill Path | Project (Workspace) Skill Path |
| :--- | :--- | :--- |
| **Antigravity (IDE / App)** | `~/.gemini/config/skills/spawriter`<br>*(Windows: `%USERPROFILE%\.gemini\config\skills\spawriter`)* | `<repo>/.agents/skills/spawriter` |
| **Gemini CLI** | `~/.gemini/skills/spawriter`<br>*(or `~/.agents/skills/spawriter`)* | `<repo>/.agents/skills/spawriter`<br>*(or `<repo>/.gemini/skills/spawriter`)* |
| **ChatGPT / Codex (CLI / Desktop)** | `~/.codex/skills/spawriter`<br>*(or `$CODEX_HOME/skills/spawriter` / `~/.agents/skills/spawriter`)* | `<repo>/.agents/skills/spawriter` |

> **Sharing Note:** `<repo>/.agents/skills/spawriter` is natively shared across **Antigravity**, **Gemini CLI**, and **Codex** at the project level, whereas each client's global user-level directory is separate by default.

## Quick Sync to Local Global Directories

### Windows (PowerShell)

Run from the repository root (`D:\dev\side\spawriter`):

```powershell
$src = ".\skills\spawriter"
$targets = @(
  "$env:USERPROFILE\.gemini\config\skills\spawriter",
  "$env:USERPROFILE\.gemini\skills\spawriter",
  "$env:USERPROFILE\.codex\skills\spawriter"
)

foreach ($dest in $targets) {
  $parent = Split-Path $dest -Parent
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  if (Test-Path $dest) { Remove-Item -Path $dest -Recurse -Force }
  Copy-Item -Path $src -Destination $dest -Recurse -Force
}
```

### macOS / Linux (Bash)

Run from the repository root:

```bash
for dest in \
  "$HOME/.gemini/config/skills/spawriter" \
  "$HOME/.gemini/skills/spawriter" \
  "$HOME/.codex/skills/spawriter"; do
  mkdir -p "$(dirname "$dest")"
  rm -rf "$dest"
  cp -R "./skills/spawriter" "$dest"
done
```

## Web App Upload Locations

### Gemini Web App (`https://gemini.google.com`)

1. Left sidebar: **More (`...`)** → **Customize**
2. Switch to the **Skills** tab (`Discover | Connectors | Skills`)
3. Click the **Create** dropdown → **Upload**
4. Upload the `skills/spawriter` folder or `spawriter.zip`
5. Invoke inline in chat via `/spawriter`, `@spawriter`, or automatic prompt matching

### ChatGPT Web App (`https://chatgpt.com`)

1. Left sidebar: **Plugins** (Plugin Directory) → **Skills** tab *(menu placement may vary slightly by workspace/plan)*
2. Click **Add** (or **New skill**) → **Upload from your computer**
3. Upload `spawriter.zip`
4. Invoke in chat via `@spawriter` or automatic prompt matching

### Package `spawriter.zip` for Web Upload

Run from `D:\dev\side\spawriter\skills` (PowerShell):

```powershell
Compress-Archive -Path .\spawriter -DestinationPath .\spawriter.zip -Force
```

> **Cloud Caveat:** Web ChatGPT and Web Gemini run in cloud sandboxes and cannot directly run your local `spawriter` CLI or connect to a local stdio MCP server unless paired with a remote MCP connector. For live control of your local Chrome browser, use **Antigravity**, **Gemini CLI**, or **Codex**.
