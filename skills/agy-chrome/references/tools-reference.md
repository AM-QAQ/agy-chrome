# `agy-chrome` Tools Reference & CDP Recipes

## Table of Contents
1. [Session & Tab Management Tools](#1-session--tab-management-tools)
2. [AX Snapshot & Semantic Interaction Tools](#2-ax-snapshot--semantic-interaction-tools)
3. [Visual, Script & Diagnostic Tools](#3-visual-script--diagnostic-tools)
4. [Common Raw `chrome_cdp` Recipes](#4-common-raw-chrome_cdp-recipes)

---

## 1. Session & Tab Management Tools

| Tool | Key Arguments | Purpose |
| :--- | :--- | :--- |
| `chrome_session_start` | `title` (req), `prefix="💬"`, `color="pink"`, `urls=[]`, `claimTabId`, `reuseGroup=true`, `bringToFront=false` | Names/colors the Chrome Tab Group, optionally opens initial URLs or claims a tab, and attaches `chrome.debugger`. |
| `chrome_session_end` | `detachBanner=true`, `closeTemporaryTabs=true`, `collapseGroup=false`, `closeGroupTabs=false` | Detaches `chrome.debugger` (hides top banner) and closes `temporary` tabs. |
| `chrome_status` | *(none)* | Returns Hub/extension connection mode (`nativeMessaging` / `websocket`), active group info, attached tabs, and `interruptedByUserAt`. |
| `chrome_list_tabs` | `urlPattern`, `titleQuery`, `currentWindowOnly=false` | Lists open tabs across Chrome windows with `tabId`, `title`, `url`, `groupId`, `groupTitle`, `controlled`, `retention`. |
| `chrome_open_tab` | `url` (req), `active=false`, `inGroup=true`, `retention="deliverable"`, `includeSnapshot=true` | Opens a tab inside the session's colored Tab Group and returns its AX snapshot. |
| `chrome_claim_tab` | `tabId` (req), `expectedUrl`, `expectedTitle`, `moveToGroup=false`, `bringToFront=false`, `includeSnapshot=true` | Takes control of an existing user tab in-place (fail-closed if URL/title changed). |
| `chrome_navigate` | `tabId`, `action="goto"\|"reload"\|"back"\|"forward"`, `url`, `forceReload=false`, `ignoreCache=false` | Navigates a controlled tab and returns updated AX snapshot. |
| `chrome_mark_tab` | `tabId`, `retention="deliverable"\|"handoff"\|"temporary"` | Updates whether an agent-opened tab stays open or auto-closes at turn end. |
| `chrome_group_tabs` | `tabIds`, `matchUrls`, `title`, `prefix`, `color`, `collapsed`, `ungroup` | Organizes tabs/groups when the user asks to tidy or group tabs. |
| `chrome_close_tab` | `tabId` or `tabIds` | Explicitly closes specified tabs. |

---

## 2. AX Snapshot & Semantic Interaction Tools

### `chrome_snapshot`
- `selector`: Scope AX tree to a container (e.g. `"main"`, `"[role='dialog']"`), ideal for huge pages.
- `interactiveOnly: true`: Strips static prose and emits only interactive `[ref]` controls + headings/dialogs.
- `diff: true`: Returns a compact notice if nothing changed in the AX tree since the previous snapshot on that tab.

### `chrome_click`
- Prefer `ref` (integer from latest snapshot). Falls back to `selector` or `x`/`y`.
- Automatically scrolls the element into view, computes content quads, and dispatches trusted CDP mouse events (`mouseMoved` -> `mousePressed` -> `mouseReleased`), with automatic DOM `.click()` fallback for visually hidden custom inputs (e.g. Tailwind `sr-only` checkboxes).
- Supports `button: "right"`, `clickCount: 2` (double-click), and `modifiers: ["Control"]` (e.g. open link in background tab).

### `chrome_fill`
- Works across native HTML forms, React controlled inputs (`_valueTracker` reset), Vue `v-model`, `<select>` (matches option `value` or visible `text`), checkboxes/radios (`"true"` / `"false"`), and `[contenteditable]` rich-text editors.
- Multi-field form pattern (saves tokens):
  1. `chrome_fill({ ref: 3, value: "alice@example.com", includeSnapshot: false })`
  2. `chrome_fill({ ref: 4, value: "Quarterly report", includeSnapshot: false })`
  3. `chrome_click({ ref: 5, includeSnapshot: true })`

### `chrome_type_and_key`
- Focuses optional `ref`/`selector`, inserts `text` at cursor without replacing existing content, and/or sends key combos (`"Enter"`, `"Tab"`, `"Escape"`, `"ArrowDown"`, `"Backspace"`, `"Control+a"`).

### `chrome_scroll` & `chrome_wait_for`
- `chrome_scroll`: Scrolls viewport or a specific scrollable container (`ref` / `selector`) by `direction` (`"down"`, `"up"`, `"left"`, `"right"`) and `amount` (fraction of viewport, default `0.8`) or `pixels`.
- `chrome_wait_for`: Polls every `200ms` up to `timeoutMs` for `text`, `textGone`, `selector`, or `urlIncludes`.

---

## 3. Visual, Script & Diagnostic Tools

- **`chrome_screenshot`**: Pass `fullPage: true` for full-document capture, `ref`/`selector` to crop a single component, and `savePath` to persist PNG/JPEG to disk (also returns inline image content).
- **`chrome_evaluate`**: Accepts expressions (`"window.localStorage.getItem('theme')"`) or async functions (`"async () => { const r = await fetch('/api/health'); return r.status; }"`). Returned value must be JSON-serializable.
- **`chrome_console_and_network`**: Returns buffered `console` logs/exceptions and `network` requests captured since debugger attach. Pass `onlyErrors: true` to isolate warnings/errors and failed/4xx/5xx HTTP requests.

---

## 4. Common Raw `chrome_cdp` Recipes

### Emulate Mobile Viewport
```json
{
  "method": "Emulation.setDeviceMetricsOverride",
  "params": {
    "width": 390,
    "height": 844,
    "deviceScaleFactor": 3,
    "mobile": true
  }
}
```
Reset afterwards with `{"method": "Emulation.clearDeviceMetricsOverride", "params": {}}`.

### Read Cookies for Current URL
```json
{
  "method": "Network.getCookies",
  "params": {}
}
```

### Emulate Dark / Light Color Scheme
```json
{
  "method": "Emulation.setEmulatedMedia",
  "params": {
    "features": [{ "name": "prefers-color-scheme", "value": "dark" }]
  }
}
```
