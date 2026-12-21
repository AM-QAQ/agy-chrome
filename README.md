<div align="center">
  <img src="./assets/logo.svg" width="84" height="84" alt="Antigravity Chrome Logo" />
  <h1>agy-chrome</h1>
  <p>Host Google Chrome automation plugin for <strong>Google Antigravity</strong> — colored task Tab Groups, in-place tab claiming, pure extension CDP engine, and automatic turn-end banner cleanup.</p>
  <p><strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a></p>
</div>

---

## Overview

`agy-chrome` lets Google Antigravity agents operate directly inside your running **host Google Chrome** (reusing your open tabs, cookies, and logged-in sessions) **without** enabling `chrome://inspect/#remote-debugging` or relying on external Puppeteer/Playwright ports.

Instead of triggering Chrome's permanent *"Chrome is being controlled by automated test software"* bar and restart confirmation prompts, `agy-chrome` uses a fixed-ID Manifest V3 extension (`Antigravity`) + Chrome Native Messaging + an Antigravity `Stop` lifecycle hook.

## Key Features

- **Colored Task Tab Groups**: Automatically organizes agent-opened pages into named, color-coded Chrome Tab Groups (e.g., pink `💬 Domain Setup`, cyan `🛠️ Frontend Debug`), keeping your personal tabs tidy.
- **In-Place Tab Claiming**: Takes control of existing logged-in user tabs in-place (`chrome_claim_tab`) with fail-closed URL/title verification — never moving or closing user tabs at turn end.
- **Active-Tab Pointer Badge & Cursor Overlay**: Dynamically swaps controlled tab favicons to a high-contrast pointer arrow over a dimmed site icon while working, shows completion (`#22c55e`) or handoff (`#facc15`) status dots on unseen background tabs, renders a smooth in-page AI cursor pulse, and restores original favicons cleanly when done.
- **Native Debugging Banner & Auto-Cleanup**: Displays Chrome's native `"Antigravity" started debugging this browser [Cancel]` infobar only during active work, and automatically detaches at turn end via the `Stop` hook (clicking **Cancel** immediately halts agent control).
- **Multi-Agent Coexistence**: Per-tab debugger locking allows `agy-chrome` to run alongside other extension-based agents (such as Codex `ChatGPT`) on separate tabs without conflict.
- **Token-Efficient AX Engine**: Built-in Accessibility (AX) tree snapshots with numeric `[ref]` targeting, React/Vue-compatible form filling, trusted input dispatch, screenshots, JS evaluation, and Console/Network ring buffers.
- **Bundled Companion Skills**: Ships progressive-disclosure Antigravity Skills (`agy-chrome` & `agy-chrome-debugging`), workspace routing rules, and a one-command `doctor` diagnostic CLI.

## Tech Stack & Architecture

- **Runtime**: Node.js `>= 20` (ES Modules, **zero external npm dependencies**)
- **Browser Extension**: Chrome Manifest V3 (`chrome.debugger` CDP 1.3, `chrome.tabGroups`, `chrome.tabs`, `chrome.runtime.connectNative`)
- **Transport**: Chrome Native Messaging (`com.antigravity.chrome`, 4-byte LE framing) + Local Leader-Elected BridgeHub (`127.0.0.1:38472`, RFC 6455 WebSocket & token-authenticated HTTP RPC)
- **Antigravity Integration**: Plugin bundle (`plugin.json`, `mcp_config.json` stdio MCP server, `hooks.json` `Stop` hook, `rules/AGENTS.md`, `skills/`)

```mermaid
flowchart LR
  AGY["Antigravity Agent"] -->|stdio MCP| MCP["server/mcp-server.mjs"]
  STOP["Stop Hook<br/>scripts/stop-hook.mjs"] -->|HTTP RPC| HUB["BridgeHub (127.0.0.1:38472)"]
  MCP <-->|Leader / HTTP| HUB
  HUB <-->|Native Messaging<br/>com.antigravity.chrome| EXT["Antigravity MV3 Extension"]
  EXT -->|tabGroups / tabs| TG["💬 Colored Tab Groups & Claiming"]
  EXT -->|chrome.debugger CDP| CDP["AX Snapshot / Input / Network / Console"]
```

## Quick Start

### 1. Register Native Host & Antigravity Plugin

**Windows (PowerShell):**
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

**macOS / Linux:**
```bash
bash ./scripts/install.sh
```

### 2. Load the Chrome Extension (One-Time)
1. Open `chrome://extensions` in Google Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder inside this repository (copied to your clipboard automatically on Windows).
3. Verify the Extension ID is `mflbbnkdoeaolomijpgjfnckhpljgion`.
4. *(Optional)* If you previously enabled `chrome://inspect/#remote-debugging`, turn it off so Chrome no longer shows the legacy automation bar.

### 3. Verify Setup
```bash
npm run doctor
npm test
```

## Project Structure

```text
agy-chrome/
├── plugin.json                  # Antigravity plugin manifest
├── mcp_config.json              # Exposes MCP server (agy-chrome_chrome, 20 tools)
├── hooks.json                   # Turn-end Stop hook (<10ms fast path when idle)
├── rules/AGENTS.md              # Always-on host Chrome routing & workflow rules
├── skills/
│   ├── agy-chrome/              # Core workflow skill, references & doctor.mjs
│   └── agy-chrome-debugging/    # Console, Network, DOM/CSS & viewport debugging skill
├── extension/                   # Chrome MV3 unpacked extension ("Antigravity": background, cdp-engine, tab-indicator)
├── server/                      # Zero-dependency MCP server, BridgeHub & Native Host
├── scripts/                     # Cross-platform installers, icon generator & Stop hook
└── tests/                       # End-to-end MCP <-> Native Host <-> Hook test suite
```

## MCP Tools Summary (20 Tools)

| Category | Tools |
| :--- | :--- |
| **Session & Lifecycle** | `chrome_session_start`, `chrome_session_end`, `chrome_status` |
| **Tabs & Tab Groups** | `chrome_list_tabs`, `chrome_open_tab`, `chrome_claim_tab`, `chrome_navigate`, `chrome_mark_tab`, `chrome_group_tabs`, `chrome_close_tab` |
| **AX & Interaction** | `chrome_snapshot`, `chrome_click`, `chrome_fill`, `chrome_type_and_key`, `chrome_scroll`, `chrome_wait_for` |
| **Visual & Debugging** | `chrome_screenshot`, `chrome_evaluate`, `chrome_console_and_network`, `chrome_cdp` |

## License

[MIT](./LICENSE)
