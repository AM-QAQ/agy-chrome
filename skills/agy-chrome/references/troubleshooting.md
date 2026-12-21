# `agy-chrome` Troubleshooting Playbook

When `chrome_status` reports `extensionConnected: false` or browser tools fail to connect, run the bundled diagnostic script first instead of guessing:

```powershell
node "<plugin-root>/skills/agy-chrome/scripts/doctor.mjs" --json
```

## Triage by Symptom

### 1. Banner still says `自动测试软件正在控制 Chrome [在“设置”中关闭]`
- **Cause**: Chrome's global remote-debugging switch (`chrome://inspect/#remote-debugging`) is still turned ON from an earlier `chrome-devtools-mcp` setup (`DevToolsActivePort` exists in Chrome's User Data directory).
- **Fix**: Tell the user they can click **「在“设置”中关闭」** directly on that banner (or uncheck **Allow remote debugging for this browser instance** in `chrome://inspect/#remote-debugging`), and keep `chrome-devtools-mcp` disabled. `agy-chrome` does **not** use remote-debugging ports; once turned off, only Chrome's clean extension banner **`“Antigravity”已开始调试此浏览器 [取消]`** will appear during active tasks.

### 2. Chrome is not running (`chromeRunning: false`)
- Ask the user to open Google Chrome (or ask permission before launching Chrome), then retry `chrome_status`.

### 3. Unpacked `Antigravity` extension is not loaded (`extensionInstalled: false`)
- Guide the user through the one-time unpacked load in host Chrome:
  1. Open `chrome://extensions`
  2. Enable **开发者模式 (Developer mode)** in the top-right corner
  3. Click **加载已解压的扩展程序 (Load unpacked)** and select `<plugin-root>/extension`
- Because `extension/manifest.json` includes a fixed RSA public `key`, its Extension ID is locked to **`mflbbnkdoeaolomijpgjfnckhpljgion`**.

### 4. Native Messaging Host not registered (`nativeHostRegistered: false`)
- Run the installer script to register `com.antigravity.chrome` in the user's OS NativeMessagingHosts config:
  - **Windows**: `powershell -ExecutionPolicy Bypass -File "<plugin-root>/scripts/install.ps1"`
  - **macOS / Linux**: `bash "<plugin-root>/scripts/install.sh"`
- Even before Native Messaging is registered, the extension automatically falls back to local WebSocket (`ws://127.0.0.1:38472/ws`) within 3 seconds once `mcp-server.mjs` is active.

### 5. `Tab is currently on a restricted browser page (chrome://...)`
- Chrome extensions cannot attach `chrome.debugger` to internal `chrome://`, `chrome-extension://`, `devtools://`, or Chrome Web Store pages.
- Use `chrome_open_tab` or `chrome_navigate` (`action: "goto"`) to move to an `http://` or `https://` URL first; CDP attaches automatically as soon as navigation reaches a web origin.
