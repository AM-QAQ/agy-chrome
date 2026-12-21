---
name: agy-chrome
description: >-
  Automate, inspect, and organize the user's host Google Chrome browser using the agy-chrome plugin (Antigravity Chrome extension + Native Messaging).
  Use when opening or interacting with web pages, reusing logged-in Chrome tabs, organizing colored Chrome Tab Groups, filling forms, extracting live page content via Accessibility (AX) snapshots, handing off login/2FA/payment steps, or diagnosing Chrome extension connectivity.
---

# Antigravity Chrome (`agy-chrome`) Workflow

`agy-chrome` drives the user's host Google Chrome directly through the **`Antigravity` MV3 extension** (`mflbbnkdoeaolomijpgjfnckhpljgion`) and **Native Messaging** (`com.antigravity.chrome`) — without enabling Chrome's global remote-debugging port (`--remote-debugging-port` / `chrome://inspect/#remote-debugging`).

This provides:
- **Colored Task Tab Groups** (e.g. pink `💬 域名托管`) for agent-opened tabs.
- **In-Place Tab Claiming** (`chrome_claim_tab`) to reuse existing logged-in user tabs without moving or closing them.
- **Active-Tab Pointer Favicon & Cursor Indicator** (`tab-indicator.js`): Controlled tabs display a pointer-arrow favicon badge over a dimmed site icon while active, transition to green (`deliverable`) or amber (`handoff`) dots on unseen background tabs, and automatically restore the clean original favicon when viewed or released.
- **Chrome's Native Extension Banner** (`“Antigravity”已开始调试此浏览器 [取消]`) while working, automatically detached at turn end by `chrome_session_end` and the plugin's `Stop` hook.

## MCP Server & CLI Fallback

- **MCP Server Name**: `agy-chrome_chrome` (or `chrome` if configured globally). Read tool schemas in `<appDataDir>/mcp/agy-chrome_chrome/<toolName>.json` before calling via `call_mcp_tool`.
- **CLI Fallback** (if MCP tools are not yet mounted in an older session):
  ```powershell
  node "<plugin-root>/server/mcp-server.mjs" --cli <rpc_method> "<json_params>"
  ```

---

## Standard 5-Step Browser Workflow

### 1. Name the Session (`chrome_session_start`)
Always call `chrome_session_start` first before opening or claiming tabs:
- Pass a short 2–6 word `title` and a friendly task-relevant `prefix` (`💬` default, `🔎` for research/lookup, `🛠️` for localhost testing) and `color` (default `"pink"`).
- **Visibility**: Leave `bringToFront: false` (background) by default. Set `bringToFront: true` **only** when the user explicitly wants a page opened/shown in front of them or wants to watch live interactions.
- If you already know the initial URL(s) to open, pass `urls: ["https://..."]` directly inside `chrome_session_start` to create the group, open the tab, and attach CDP in one call.

### 2. Choose: Claim Existing Tab vs. Open New Tab
- **Operate on user's open/logged-in page**:
  1. Call `chrome_list_tabs` (optionally with `urlPattern` or `titleQuery`).
  2. Call `chrome_claim_tab` passing `tabId`, `expectedUrl`, and `expectedTitle` from the `chrome_list_tabs` output.
  3. Keep `moveToGroup: false` so the user's tab stays in its original position (only pass `moveToGroup: true` or use `chrome_group_tabs` when the user explicitly asks to organize tabs).
- **Open a new page**:
  - Call `chrome_open_tab` with `url` and appropriate `retention`:
    - `"deliverable"` (default): Requested page, dashboard, document, or final result to leave open in the `💬 <任务名>` group.
    - `"temporary"`: Intermediate search/reference tab that should **auto-close** when the turn ends.
    - `"handoff"`: Page waiting for user sign-in, 2FA, CAPTCHA, or payment approval across turns.

### 3. Inspect & Act via Accessibility (`[ref]`) Loop
1. Read the AX snapshot returned by `chrome_open_tab` / `chrome_claim_tab` / `chrome_snapshot`. Every interactive control has a numeric `[ref]` (e.g. `[4] button "Submit"`, `[7] textbox "Email"`).
2. Target actions by `ref`:
   - `chrome_click({ ref: 4, includeSnapshot: true })`
   - `chrome_fill({ ref: 7, value: "hello", pressEnter: true, includeSnapshot: true })`
   - `chrome_type_and_key({ key: "Escape", includeSnapshot: true })`
   - `chrome_scroll({ direction: "down", amount: 0.8, includeSnapshot: true })`
3. **Efficiency rules**:
   - Keep `includeSnapshot: true` on state-changing actions so you get the updated `[ref]` tree immediately without an extra round-trip. When filling multiple fields in one form, pass `includeSnapshot: false` on earlier fields and `includeSnapshot: true` on the final field/submit.
   - Never guess `[ref]` numbers or reuse stale `[ref]` IDs after navigation or modal transitions.
   - Do not re-navigate (`chrome_navigate` `action: "goto"`) to the exact URL a tab is already on — use `action: "reload"` only when intentionally refreshing.
   - Prefer AX snapshots over `chrome_screenshot`; take screenshots only when visual layout, canvas/charts, or image content matters.

### 4. Handle User Handoffs & Interruptions
- **Login / 2FA / CAPTCHA / Payment**: Never solve or bypass CAPTCHAs or bot gates, and never submit payments without explicit user action. Call `chrome_mark_tab({ retention: "handoff" })`, bring the tab to front if helpful (`chrome_claim_tab` / `chrome_navigate`), and ask the user to complete the step in Chrome and reply when ready.
- **User Clicked「取消」(`USER_INTERRUPTED`)**: If the user clicks **「取消」** on Chrome's `“Antigravity”已开始调试此浏览器` banner, stop browser calls immediately. Summarize naturally (e.g., *"浏览器调试已在扩展中停止，需要我继续操作吗？"*), avoiding raw internal error codes. Only call `chrome_session_start` again after the user asks to resume.

### 5. Clean Turn Completion (`chrome_session_end`)
- When browser work for the turn is complete, call `chrome_session_end({ detachBanner: true, closeTemporaryTabs: true })` (the plugin's `Stop` hook also runs this automatically as a safety net when your turn ends).

---

## Detailed References & Diagnostic Script

Load these files only when needed:
- **Complete Tool Schemas, Batching & Raw CDP Recipes**: [references/tools-reference.md](./references/tools-reference.md)
- **Tab Claiming, Retention Marks & Untrusted-Page Safety Policy**: [references/tab-lifecycle-and-safety.md](./references/tab-lifecycle-and-safety.md)
- **Connection & Banner Troubleshooting Guide**: [references/troubleshooting.md](./references/troubleshooting.md)
- **One-Command Environment & Bridge Doctor**: Run `node "<plugin-root>/skills/agy-chrome/scripts/doctor.mjs"` (or `--json`) to check Chrome process status, remote-debugging port banner conflicts, Native Messaging registry, unpacked extension state, and live Hub connectivity.
