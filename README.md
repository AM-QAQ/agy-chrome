<div align="center">
  <img src="./assets/logo.svg" width="76" height="76" alt="agy-chrome" />
  <h1>agy-chrome</h1>
  <p>Native host Chrome automation plugin for <strong>Google Antigravity</strong>.</p>
  <p><strong>English</strong> · <a href="./docs/zh-CN.md">简体中文</a></p>
</div>

## Features

- **Colored Tab Groups** — Organizes agent-opened tabs into dedicated Chrome Tab Groups (e.g. `💬 Domain Setup`).
- **In-Place Tab Claiming** — Reuses open, logged-in user tabs in place without moving or closing them.
- **Active-Tab Pointer Badge** — Shows a pointer arrow on controlled tab favicons, status dots on background completion, and a smooth in-page cursor.
- **Native Banner & Auto-Cleanup** — Uses Chrome's native extension debugging bar (no `--remote-debugging-port`) and detaches automatically at turn end via `Stop` hook.
- **Pure Extension CDP Engine** — Accessibility (`[ref]`) snapshots, React/Vue form input, screenshots, JS eval, and Console/Network buffers.
- **Companion Skills** — Ships `agy-chrome` and `agy-chrome-debugging` skills, routing rules, and a `doctor` CLI.

## Tech Stack & Architecture

- **Runtime**: Node.js `>= 20` (ESM, zero external npm dependencies)
- **Extension**: Chrome Manifest V3 (`chrome.debugger` CDP 1.3, `tabGroups`, `tabs`, `favicon`, `scripting`)
- **Transport**: Chrome Native Messaging (`com.antigravity.chrome`) + local BridgeHub (`127.0.0.1:38472`)
- **Plugin Bundle**: `plugin.json` + `mcp_config.json` (20 MCP tools) + `hooks.json` (`Stop` hook) + `rules/` + `skills/`

<p align="center">
  <img src="./assets/architecture.svg" width="840" alt="agy-chrome Architecture" />
</p>

## Quick Start

**1. Register Native Host & Plugin**

```powershell
# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

```bash
# macOS / Linux
bash ./scripts/install.sh
```

**2. Load Chrome Extension (One-Time)**

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder (`ID: mflbbnkdoeaolomijpgjfnckhpljgion`).

**3. Verify**

```bash
npm run doctor
npm test
```

## Structure

```text
agy-chrome/
├── plugin.json                # Antigravity plugin manifest
├── mcp_config.json            # MCP server config (20 tools)
├── hooks.json                 # Turn-end Stop hook
├── rules/AGENTS.md            # Host Chrome routing rules
├── skills/                    # agy-chrome & agy-chrome-debugging skills
├── extension/                 # Chrome MV3 extension ("Antigravity")
├── server/                    # Zero-dependency MCP server, BridgeHub & Native Host
├── scripts/                   # Installers, icon generator & Stop hook
└── tests/                     # End-to-end protocol tests
```

## MCP Tools

| Category | Tools |
| :--- | :--- |
| **Session** | `chrome_session_start`, `chrome_session_end`, `chrome_status` |
| **Tabs & Groups** | `chrome_list_tabs`, `chrome_open_tab`, `chrome_claim_tab`, `chrome_navigate`, `chrome_mark_tab`, `chrome_group_tabs`, `chrome_close_tab` |
| **AX & Input** | `chrome_snapshot`, `chrome_click`, `chrome_fill`, `chrome_type_and_key`, `chrome_scroll`, `chrome_wait_for` |
| **Debug & CDP** | `chrome_screenshot`, `chrome_evaluate`, `chrome_console_and_network`, `chrome_cdp` |

## License

[MIT](./LICENSE)
