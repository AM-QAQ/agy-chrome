<div align="center">
  <img src="./assets/logo.svg" width="84" height="84" alt="Antigravity Chrome Logo" />
  <h1>agy-chrome</h1>
  <p>面向 <strong>Google Antigravity</strong> 的宿主机 Chrome 原生控制插件 —— 支持彩色任务标签组、已有标签原地认领、纯扩展 CDP 引擎与回合结束横幅自动收起。</p>
  <p><a href="./README.md">English</a> | <strong>简体中文</strong></p>
</div>

---

## 项目简介

`agy-chrome` 让 Google Antigravity 智能体能够直接控制你正在使用的**宿主机 Google Chrome**（无缝复用已打开标签页与登录态），**无需开启** `chrome://inspect/#remote-debugging` 远程调试端口，也不依赖外部 Puppeteer / Playwright 进程。

告别常驻的「自动测试软件正在控制 Chrome」横幅与浏览器重启确认弹窗：通过固定扩展 ID 的 Manifest V3 扩展（`Antigravity`）+ Chrome Native Messaging + Antigravity `Stop` 生命周期钩子实现原生体验。

## 核心特性

- **专属彩色任务标签组**：自动将智能体新开的网页归入彩色胶囊标签组（如粉色 `💬 域名托管`、青色 `🛠️ 前端联调`），不打乱个人标签栏。
- **已有标签原地认领**：通过 `chrome_claim_tab` 原地接管已登录标签页（带 URL/标题防误认快照校验），不挪动标签位置、回合结束绝不误关用户标签页。
- **受控标签页箭头图标与光标指示**：操作指定标签页时自动将其 Favicon 切换为「半透明原图标 + 黑白高亮指针箭头」（并在页面内显示平滑光标脉冲），后台完成或等待接力时显示绿/黄状态圆点，查看或释放后自动无损还原原网页图标。
- **原生调试提示条与自动收尾**：仅在操作期间显示 Chrome 原生 `“Antigravity”已开始调试此浏览器 [取消]`，回合结束由 `Stop` 钩子自动释放收起；随时点击 **「取消」** 即可一键中断控制。
- **多智能体并行共存**：采用单标签页粒度（Per-Tab）调试锁，可与 Codex `ChatGPT` 等同类扩展在不同标签页同时并行工作、互不抢占。
- **高省流无障碍树（AX）内核**：内置 `[ref]` 编号无障碍树快照、兼容 React/Vue 受控组件的表单填写、真实鼠标键盘事件派发、截图、JS 执行及 Console/Network 环形缓冲诊断。
- **内置配套 Skills**：随插件打包渐进式披露技能（`agy-chrome` 与 `agy-chrome-debugging`）、常驻路由规则与一键诊断工具 `doctor`。

## 技术栈与架构

- **运行环境**：Node.js `>= 20`（原生 ES Modules，**零外部 npm 依赖**）
- **浏览器扩展**：Chrome Manifest V3（`chrome.debugger` CDP 1.3、`chrome.tabGroups`、`chrome.tabs`、`chrome.runtime.connectNative`）
- **通信层**：Chrome Native Messaging（`com.antigravity.chrome` 4 字节小端帧协议）+ 本地自动选主桥接中心 `BridgeHub`（`127.0.0.1:38472`，RFC 6455 WebSocket 与鉴权 HTTP RPC）
- **Antigravity 集成**：标准插件封装（`plugin.json`、`mcp_config.json`、`hooks.json` `Stop` 钩子、`rules/AGENTS.md`、`skills/`）

```mermaid
flowchart LR
  AGY["Antigravity Agent"] -->|stdio MCP| MCP["server/mcp-server.mjs"]
  STOP["Stop 钩子<br/>scripts/stop-hook.mjs"] -->|HTTP RPC| HUB["BridgeHub (127.0.0.1:38472)"]
  MCP <-->|选主 / HTTP| HUB
  HUB <-->|Native Messaging<br/>com.antigravity.chrome| EXT["Antigravity MV3 扩展"]
  EXT -->|tabGroups / tabs| TG["💬 彩色标签组 & 原地认领"]
  EXT -->|chrome.debugger CDP| CDP["AX 快照 / 键鼠输入 / 网络与控制台"]
```

## 快速开始

### 1. 注册原生宿主与 Antigravity 插件

**Windows (PowerShell)：**
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

**macOS / Linux：**
```bash
bash ./scripts/install.sh
```

### 2. 在 Chrome 加载扩展（仅需一次）
1. 在主 Chrome 打开 `chrome://extensions` 并开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择本仓库下的 `extension/` 目录（Windows 安装脚本已自动复制路径到剪贴板）。
3. 确认扩展 ID 为 `mflbbnkdoeaolomijpgjfnckhpljgion`。
4. *(可选)* 若此前开启过 `chrome://inspect/#remote-debugging`，点击旧横幅上的「在“设置”中关闭」即可彻底关闭旧远程调试提示。

### 3. 自检与测试
```bash
npm run doctor
npm test
```

## 目录结构

```text
agy-chrome/
├── plugin.json                  # Antigravity 插件清单
├── mcp_config.json              # 插件内置 MCP 服务配置 (agy-chrome_chrome，共 20 个工具)
├── hooks.json                   # 回合结束 Stop 钩子配置（空闲回合 <10ms 快速退出）
├── rules/AGENTS.md              # 常驻主机浏览器路由与操作规范
├── skills/
│   ├── agy-chrome/              # 核心浏览器自动化 Skill、分层手册与 doctor.mjs
│   └── agy-chrome-debugging/    # 前端 Console/Network/DOM/响应式视口联调 Skill
├── extension/                   # Chrome MV3 扩展源码 ("Antigravity"：含 background / cdp-engine / tab-indicator)
├── server/                      # 零依赖 MCP 服务端、BridgeHub 与 Native Host
├── scripts/                     # 跨平台安装卸载脚本、图标生成与 Stop 钩子脚本
└── tests/                       # MCP <-> Native Host <-> Stop 钩子端到端测试集
```

## 内置 MCP 工具概览（共 20 个）

| 分类 | 工具列表 |
| :--- | :--- |
| **会话与生命周期** | `chrome_session_start`, `chrome_session_end`, `chrome_status` |
| **标签与彩色分组** | `chrome_list_tabs`, `chrome_open_tab`, `chrome_claim_tab`, `chrome_navigate`, `chrome_mark_tab`, `chrome_group_tabs`, `chrome_close_tab` |
| **无障碍感知与交互** | `chrome_snapshot`, `chrome_click`, `chrome_fill`, `chrome_type_and_key`, `chrome_scroll`, `chrome_wait_for` |
| **视觉与前端调试** | `chrome_screenshot`, `chrome_evaluate`, `chrome_console_and_network`, `chrome_cdp` |

## 开源协议

[MIT](./LICENSE)
