<div align="center">
  <img src="../assets/logo.svg" width="76" height="76" alt="agy-chrome" />
  <h1>agy-chrome</h1>
  <p>面向 <strong>Google Antigravity</strong> 的宿主机 Chrome 原生控制插件。</p>
  <p><a href="../README.md">English</a> · <strong>简体中文</strong></p>
</div>

## 核心功能

- **彩色任务标签组** — 自动将新建网页归入专属彩色标签组（如 `💬 域名托管`），保持个人标签栏整洁。
- **已有标签原地认领** — 原地复用已登录标签页与会话状态，不挪动位置、结束不误关。
- **受控标签箭头图标** — 操作中标签图标显示指针箭头与页面内平滑光标，后台完成显示状态圆点，释放自动还原。
- **原生调试条自动收尾** — 无需开启远程调试端口，回合结束通过 `Stop` 钩子自动收起调试横幅。
- **纯扩展 CDP 引擎** — 内置 `[ref]` 无障碍树快照、React/Vue 表单输入、截图、JS 执行及 Console/Network 诊断缓冲。
- **配套 Skills** — 内置 `agy-chrome` 与 `agy-chrome-debugging` 技能、常驻路由规则与 `doctor` 诊断命令。

## 技术栈与架构

- **运行环境**：Node.js `>= 20`（原生 ESM，零外部 npm 依赖）
- **浏览器扩展**：Chrome Manifest V3（`chrome.debugger` CDP 1.3、`tabGroups`、`tabs`、`favicon`、`scripting`）
- **通信机制**：Chrome Native Messaging（`com.antigravity.chrome`）+ 本地 `BridgeHub`（`127.0.0.1:38472`）
- **插件封装**：`plugin.json` + `mcp_config.json`（20 个工具）+ `hooks.json`（`Stop` 钩子）+ `rules/` + `skills/`

<p align="center">
  <img src="../assets/architecture.zh-CN.svg" width="840" alt="agy-chrome 架构图" />
</p>

## 快速开始

**1. 注册原生宿主与插件**

```powershell
# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

```bash
# macOS / Linux
bash ./scripts/install.sh
```

**2. 加载 Chrome 扩展（仅需一次）**

1. 打开 `chrome://extensions` 并开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择仓库内的 `extension/` 目录（固定 ID：`mflbbnkdoeaolomijpgjfnckhpljgion`）。

**3. 自检验证**

```bash
npm run doctor
npm test
```

## 目录结构

```text
agy-chrome/
├── plugin.json                # Antigravity 插件清单
├── mcp_config.json            # MCP 服务配置（20 个工具）
├── hooks.json                 # 回合结束 Stop 钩子
├── rules/AGENTS.md            # 宿主机浏览器路由规则
├── skills/                    # agy-chrome 与 agy-chrome-debugging 技能
├── extension/                 # Chrome MV3 扩展源码 ("Antigravity")
├── server/                    # 零依赖 MCP 服务端、BridgeHub 与 Native Host
├── scripts/                   # 跨平台安装脚本、图标生成与 Stop 钩子脚本
└── tests/                     # 端到端协议测试集
```

## MCP 工具列表

| 分类 | 工具 |
| :--- | :--- |
| **会话控制** | `chrome_session_start`, `chrome_session_end`, `chrome_status` |
| **标签与分组** | `chrome_list_tabs`, `chrome_open_tab`, `chrome_claim_tab`, `chrome_navigate`, `chrome_mark_tab`, `chrome_group_tabs`, `chrome_close_tab` |
| **快照与交互** | `chrome_snapshot`, `chrome_click`, `chrome_fill`, `chrome_type_and_key`, `chrome_scroll`, `chrome_wait_for` |
| **调试与 CDP** | `chrome_screenshot`, `chrome_evaluate`, `chrome_console_and_network`, `chrome_cdp` |

## 开源协议

[MIT](../LICENSE)
