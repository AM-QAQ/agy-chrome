---
name: agy-chrome-debugging
description: >-
  Live frontend, console, network, DOM/CSS, and responsive-layout debugging in host Google Chrome using agy-chrome.
  Use when reproducing web app bugs on localhost or staging/production sites, inspecting browser Console errors or failed API/CORS/auth network requests, checking live DOM/CSS styles, or verifying UI fixes visually.
---

# Live Frontend & Web App Debugging (`agy-chrome-debugging`)

Use this skill alongside `agy-chrome` when diagnosing frontend bugs, API failures, layout glitches, or verifying code fixes in the user's host Chrome.

## 1. Reproducing Console & Network Errors

1. **Start or Reuse Debug Session**:
   ```json
   // Call chrome_session_start
   { "title": "前端页面调试", "prefix": "🛠️", "color": "cyan" }
   ```
   - If the user already has the broken page open (with logged-in session state), call `chrome_list_tabs` -> `chrome_claim_tab`.
   - If testing a local dev server (e.g. `http://localhost:5173`), call `chrome_open_tab({ url: "http://localhost:5173" })`.
2. **Trigger the Flow**:
   - Note that `Network` and `Runtime`/`Log` buffering start as soon as `agy-chrome` attaches to the tab.
   - If the error occurs on initial page load and you claimed an already-loaded tab, call `chrome_console_and_network({ clear: true })` followed by `chrome_navigate({ action: "reload" })` so initial-load exceptions and failed requests are captured cleanly.
3. **Inspect Errors First**:
   - Call `chrome_console_and_network({ onlyErrors: true })` to get uncaught exceptions, `console.error` / `console.warn` stack locations, and HTTP `4xx`/`5xx`/CORS/network failures without flooding context.
   - Call `chrome_console_and_network({ onlyErrors: false, urlFilter: "/api/" })` when inspecting specific API traffic.

## 2. Inspecting Live DOM, Computed CSS & App State

Use `chrome_evaluate` for targeted read-only inspection without editing app source code:

- **Check Element Bounding Boxes & Overflow**:
  ```js
  () => {
    const offenders = [];
    for (const el of document.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.right > window.innerWidth + 1) {
        offenders.push({ tag: el.tagName, cls: el.className, right: Math.round(r.right), vw: window.innerWidth });
      }
    }
    return offenders.slice(0, 10);
  }
  ```
- **Inspect Computed Styles**:
  ```js
  () => {
    const el = document.querySelector('.target-selector');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { display: cs.display, position: cs.position, zIndex: cs.zIndex, color: cs.color, backgroundColor: cs.backgroundColor };
  }
  ```

## 3. Responsive Viewport & Theme Verification

1. **Test Mobile / Tablet Breakpoints** via `chrome_cdp`:
   - Mobile (`390x844`):
     `chrome_cdp({ method: "Emulation.setDeviceMetricsOverride", params: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } })`
   - Tablet (`768x1024`):
     `chrome_cdp({ method: "Emulation.setDeviceMetricsOverride", params: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true } })`
2. **Capture Visual Proof**:
   - Call `chrome_screenshot` (or crop to a component via `selector` / `ref`) to inspect visual alignment, contrast, and text wrapping.
3. **Always Restore Viewport Before Finishing**:
   - Call `chrome_cdp({ method: "Emulation.clearDeviceMetricsOverride", params: {} })` so the user's Chrome tab is not left stuck in mobile emulation mode, then call `chrome_session_end`.
