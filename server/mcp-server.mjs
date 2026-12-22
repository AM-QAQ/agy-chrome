#!/usr/bin/env node
/**
 * agy-chrome Zero-Dependency MCP Server & CLI Client
 * Exposes Codex-style Host Chrome tools over stdio MCP (JSON-RPC 2.0) and `--cli` mode.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { BridgeHub, forwardRpcToLeader } from './bridge-hub.mjs';
import { markBrowserTurnActive } from './constants.mjs';

const TOOLS = [
  {
    name: 'chrome_session_start',
    description:
      'Start or update a named Antigravity browser session in the host Chrome browser (Codex nameSession equivalent). ' +
      'Configures the colored Chrome Tab Group (e.g. "💬 域名托管"), optionally opens URLs inside the group or claims an existing tab, ' +
      'and activates Chrome\'s native debugging banner ("“Antigravity”已开始调试此浏览器 [取消]"). Call this first at the start of any browser task.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Short 2–6 word task name shown on the Chrome Tab Group pill (e.g. "域名托管", "本地前端联调").'
        },
        prefix: {
          type: 'string',
          default: '💬',
          description: 'Friendly task-relevant emoji prefix (default "💬", or e.g. "🔎", "🛠️").'
        },
        color: {
          type: 'string',
          enum: ['pink', 'blue', 'cyan', 'purple', 'green', 'yellow', 'orange', 'red', 'grey'],
          default: 'pink',
          description: 'Chrome Tab Group pill color (default "pink").'
        },
        urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of http(s) URLs to open directly inside this task Tab Group.'
        },
        claimTabId: {
          type: 'number',
          description: 'Optional existing tabId (from chrome_list_tabs) to claim in-place immediately.'
        },
        reuseGroup: {
          type: 'boolean',
          default: true,
          description: 'Reuse the current session Tab Group if it still exists (default true).'
        },
        bringToFront: {
          type: 'boolean',
          default: false,
          description: 'Bring tab/browser to foreground. Keep false by default unless user asked to see/open the page.'
        }
      },
      required: ['title']
    }
  },
  {
    name: 'chrome_session_end',
    description:
      'End the active browser turn: detaches Chrome\'s native debugging banner ("“Antigravity”已开始调试此浏览器"), ' +
      'auto-closes tabs marked as "temporary", and leaves "deliverable"/"handoff" and claimed user tabs open.',
    inputSchema: {
      type: 'object',
      properties: {
        detachBanner: {
          type: 'boolean',
          default: true,
          description: 'Detach chrome.debugger so the top debugging banner disappears immediately (default true).'
        },
        closeTemporaryTabs: {
          type: 'boolean',
          default: true,
          description: 'Close agent-created tabs marked with retention="temporary" (default true).'
        },
        collapseGroup: {
          type: 'boolean',
          default: false,
          description: 'Collapse the task Tab Group pill when finished (default false).'
        },
        closeGroupTabs: {
          type: 'boolean',
          default: false,
          description: 'Close all tabs in the task Tab Group (only set true when user explicitly asked to close them).'
        }
      }
    }
  },
  {
    name: 'chrome_status',
    description:
      'Check Antigravity Chrome extension & Native Messaging connection health, active Tab Group info, attached tabs, and whether the user clicked Cancel ("取消") on the debugging banner.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'chrome_list_tabs',
    description:
      'List open tabs across host Google Chrome windows with tabId, title, url, group info, active/pinned state, and control status.',
    inputSchema: {
      type: 'object',
      properties: {
        urlPattern: {
          type: 'string',
          description: 'Optional case-insensitive substring to filter tab URLs.'
        },
        titleQuery: {
          type: 'string',
          description: 'Optional case-insensitive substring to filter tab titles.'
        },
        currentWindowOnly: {
          type: 'boolean',
          default: false,
          description: 'Only list tabs in the last focused Chrome window.'
        }
      }
    }
  },
  {
    name: 'chrome_open_tab',
    description:
      'Open a new tab inside the session\'s colored Chrome Tab Group, attach CDP, and return its Accessibility (AX) snapshot with element [ref] indices.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Target URL to open (e.g. "https://example.com" or "http://localhost:3000").'
        },
        active: {
          type: 'boolean',
          default: false,
          description: 'Keep false (background) unless the user wants the page brought in front of them.'
        },
        inGroup: {
          type: 'boolean',
          default: true,
          description: 'Place the new tab inside the session\'s colored Tab Group (default true).'
        },
        retention: {
          type: 'string',
          enum: ['deliverable', 'handoff', 'temporary'],
          default: 'deliverable',
          description: '"deliverable" stays open in the group; "handoff" stays open for user login/input; "temporary" auto-closes at turn end.'
        },
        includeSnapshot: {
          type: 'boolean',
          default: true,
          description: 'Include initial AX tree snapshot with [ref] IDs in the response (default true).'
        }
      },
      required: ['url']
    }
  },
  {
    name: 'chrome_claim_tab',
    description:
      'Claim an already-open user tab in-place (reusing its logged-in cookies & state) without moving it out of position by default. Verifies expectedUrl/expectedTitle fail-closed.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Numeric tabId from chrome_list_tabs.'
        },
        expectedUrl: {
          type: 'string',
          description: 'Expected URL (or prefix) from chrome_list_tabs to guard against stale tabId.'
        },
        expectedTitle: {
          type: 'string',
          description: 'Optional expected title substring from chrome_list_tabs.'
        },
        moveToGroup: {
          type: 'boolean',
          default: false,
          description: 'Keep false so user tabs stay in-place; set true only if user asked to group existing tabs.'
        },
        bringToFront: {
          type: 'boolean',
          default: false,
          description: 'Activate/focus this tab in Chrome.'
        },
        includeSnapshot: {
          type: 'boolean',
          default: true,
          description: 'Return fresh AX snapshot after claiming (default true).'
        }
      },
      required: ['tabId']
    }
  },
  {
    name: 'chrome_navigate',
    description:
      'Navigate a controlled tab to a URL, reload, or go back/forward in history. Skips redundant same-URL goto unless forceReload=true.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Target tabId (defaults to last selected controlled tab).'
        },
        action: {
          type: 'string',
          enum: ['goto', 'reload', 'back', 'forward'],
          default: 'goto',
          description: 'Navigation action.'
        },
        url: {
          type: 'string',
          description: 'Target URL when action="goto".'
        },
        forceReload: {
          type: 'boolean',
          default: false,
          description: 'Force navigation even if tab is already on the exact same URL.'
        },
        ignoreCache: {
          type: 'boolean',
          default: false,
          description: 'Bypass browser cache when action="reload".'
        },
        includeSnapshot: {
          type: 'boolean',
          default: true,
          description: 'Return fresh AX snapshot after navigation completes (default true).'
        }
      }
    }
  },
  {
    name: 'chrome_mark_tab',
    description:
      'Update the turn-end cleanup mark of an agent-created tab: "deliverable" (keep open), "handoff" (waiting for user login/approval), or "temporary" (auto-close on turn end).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Target tabId (defaults to last selected controlled tab).'
        },
        retention: {
          type: 'string',
          enum: ['deliverable', 'handoff', 'temporary'],
          description: 'Lifecycle retention policy.'
        }
      },
      required: ['retention']
    }
  },
  {
    name: 'chrome_group_tabs',
    description:
      'Organize Chrome tabs and Tab Groups: add tabs by ID or URL substring to a group, rename/recolor/collapse the group, or ungroup tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        tabIds: {
          type: 'array',
          items: { type: 'number' },
          description: 'Tab IDs to group or ungroup.'
        },
        matchUrls: {
          type: 'array',
          items: { type: 'string' },
          description: 'URL substrings of open tabs to match and group.'
        },
        title: {
          type: 'string',
          description: 'Optional new title for the Tab Group.'
        },
        prefix: {
          type: 'string',
          default: '💬',
          description: 'Emoji prefix when updating title.'
        },
        color: {
          type: 'string',
          enum: ['pink', 'blue', 'cyan', 'purple', 'green', 'yellow', 'orange', 'red', 'grey'],
          description: 'Optional new color for the Tab Group.'
        },
        collapsed: {
          type: 'boolean',
          description: 'Collapse (true) or expand (false) the Tab Group.'
        },
        ungroup: {
          type: 'boolean',
          default: false,
          description: 'Remove matched tabs from their Tab Group.'
        }
      }
    }
  },
  {
    name: 'chrome_close_tab',
    description: 'Close one or more Chrome tabs by tabId or tabIds.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Single tabId to close.' },
        tabIds: { type: 'array', items: { type: 'number' }, description: 'Multiple tabIds to close.' }
      }
    }
  },
  {
    name: 'chrome_snapshot',
    description:
      'Capture the Accessibility (AX) tree snapshot of a tab with interactive element [ref] indices (e.g. [1], [2]). ' +
      'Prefer AX snapshots over screenshots for fast, token-efficient inspection and interaction.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Target tabId (defaults to last selected controlled tab).'
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector to scope the AX snapshot to a specific container.'
        },
        interactiveOnly: {
          type: 'boolean',
          default: false,
          description: 'Emit only interactive controls and top headings/dialogs for dense pages.'
        },
        diff: {
          type: 'boolean',
          default: false,
          description: 'Report short notice if AX tree has not changed since previous snapshot.'
        }
      }
    }
  },
  {
    name: 'chrome_click',
    description:
      'Click an element on the page by [ref] index from chrome_snapshot, CSS selector, or [x, y] coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tabId (defaults to last selected controlled tab).' },
        ref: { type: 'number', description: 'Element [ref] number from the latest chrome_snapshot (preferred).' },
        selector: { type: 'string', description: 'Fallback CSS selector if ref is not used.' },
        x: { type: 'number', description: 'Fallback viewport X coordinate.' },
        y: { type: 'number', description: 'Fallback viewport Y coordinate.' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], default: 'left' },
        clickCount: { type: 'number', default: 1, description: 'Set 2 for double-click.' },
        modifiers: {
          type: 'array',
          items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] },
          description: 'Optional modifier keys held during click.'
        },
        includeSnapshot: {
          type: 'boolean',
          default: true,
          description: 'Automatically return updated AX snapshot after clicking (default true).'
        }
      }
    }
  },
  {
    name: 'chrome_fill',
    description:
      'Set the value of an <input>, <textarea>, <select>, checkbox/radio, or [contenteditable] element by [ref] or CSS selector (React/Vue compatible).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tabId (defaults to last selected controlled tab).' },
        ref: { type: 'number', description: 'Element [ref] number from the latest chrome_snapshot (preferred).' },
        selector: { type: 'string', description: 'Fallback CSS selector.' },
        value: {
          type: 'string',
          description: 'Value to set ("true"/"false" for checkboxes, option value or visible text for <select>).'
        },
        pressEnter: {
          type: 'boolean',
          default: false,
          description: 'Press Enter immediately after filling (useful for search boxes).'
        },
        includeSnapshot: {
          type: 'boolean',
          default: false,
          description: 'Include updated AX snapshot after filling (set true when submitting or changing UI).'
        }
      },
      required: ['value']
    }
  },
  {
    name: 'chrome_type_and_key',
    description:
      'Type raw text at cursor or press keyboard keys/shortcuts (e.g. "Enter", "Tab", "Escape", "ArrowDown", "Control+a").',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tabId (defaults to last selected controlled tab).' },
        ref: { type: 'number', description: 'Optional element [ref] to focus before typing/pressing key.' },
        selector: { type: 'string', description: 'Optional CSS selector to focus first.' },
        text: { type: 'string', description: 'Text to insert at current cursor position.' },
        key: { type: 'string', description: 'Key or shortcut combination (e.g. "Enter", "Escape", "Control+Enter").' },
        includeSnapshot: { type: 'boolean', default: true }
      }
    }
  },
  {
    name: 'chrome_scroll',
    description: 'Scroll the page viewport or a specific scrollable container by [ref], selector, or coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        ref: { type: 'number', description: 'Optional scrollable element [ref].' },
        selector: { type: 'string', description: 'Optional scrollable container CSS selector.' },
        direction: { type: 'string', enum: ['down', 'up', 'left', 'right'], default: 'down' },
        amount: { type: 'number', default: 0.8, description: 'Fraction of viewport height/width to scroll (default 0.8).' },
        pixels: { type: 'number', description: 'Exact pixel distance (overrides amount).' },
        includeSnapshot: { type: 'boolean', default: true }
      }
    }
  },
  {
    name: 'chrome_wait_for',
    description: 'Wait for text to appear/disappear, a CSS selector to match, a URL substring, or a short delay.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        text: { type: 'string', description: 'Wait until visible page text contains this substring.' },
        textGone: { type: 'string', description: 'Wait until visible page text no longer contains this substring.' },
        selector: { type: 'string', description: 'Wait until CSS selector matches an element.' },
        urlIncludes: { type: 'string', description: 'Wait until page URL includes this substring.' },
        delayMs: { type: 'number', description: 'Fixed wait in ms when no condition is given.' },
        timeoutMs: { type: 'number', default: 10000 }
      }
    }
  },
  {
    name: 'chrome_screenshot',
    description:
      'Capture a visual PNG/JPEG screenshot of the viewport, full page, or a specific [ref]/selector element.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        format: { type: 'string', enum: ['png', 'jpeg'], default: 'png' },
        quality: { type: 'number', default: 82, description: 'JPEG quality (1-100).' },
        fullPage: { type: 'boolean', default: false },
        ref: { type: 'number', description: 'Optional element [ref] to crop screenshot to.' },
        selector: { type: 'string', description: 'Optional CSS selector to crop screenshot to.' },
        savePath: { type: 'string', description: 'Optional file path to write the image to on disk.' }
      }
    }
  },
  {
    name: 'chrome_evaluate',
    description:
      'Evaluate a JavaScript expression or async function inside the controlled page and return its JSON-serializable result.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        expression: {
          type: 'string',
          description: 'JS expression (e.g. "document.title") or function (e.g. "() => ({ url: location.href })").'
        }
      },
      required: ['expression']
    }
  },
  {
    name: 'chrome_console_and_network',
    description:
      'Read buffered browser Console messages, uncaught JS exceptions, and Network requests captured on the attached tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        onlyErrors: {
          type: 'boolean',
          default: false,
          description: 'Filter to console errors/warnings and failed/4xx/5xx network requests only.'
        },
        urlFilter: {
          type: 'string',
          description: 'Filter network requests by URL substring.'
        },
        clear: {
          type: 'boolean',
          default: false,
          description: 'Clear buffered logs after reading.'
        }
      }
    }
  },
  {
    name: 'chrome_cdp',
    description:
      'Send a raw Chrome DevTools Protocol (CDP 1.3) command to the controlled tab (escape hatch for Emulation, Network, DOM, CSS, Performance, etc.).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        method: { type: 'string', description: 'CDP method name, e.g. "Emulation.setDeviceMetricsOverride".' },
        params: { type: 'object', description: 'CDP command parameters object.' }
      },
      required: ['method']
    }
  }
];

const TOOL_TO_RPC = {
  chrome_session_start: 'session_start',
  chrome_session_end: 'session_end',
  chrome_status: 'status',
  chrome_list_tabs: 'list_tabs',
  chrome_open_tab: 'open_tab',
  chrome_claim_tab: 'claim_tab',
  chrome_navigate: 'navigate',
  chrome_mark_tab: 'mark_tab',
  chrome_group_tabs: 'group_tabs',
  chrome_close_tab: 'close_tab',
  chrome_snapshot: 'snapshot',
  chrome_click: 'click',
  chrome_fill: 'fill',
  chrome_type_and_key: 'type_and_key',
  chrome_scroll: 'scroll',
  chrome_wait_for: 'wait_for',
  chrome_screenshot: 'screenshot',
  chrome_evaluate: 'evaluate',
  chrome_console_and_network: 'diagnostics'
};

function formatToolResponse(toolName, res, toolArgs) {
  if (toolName === 'chrome_screenshot' && res?.data) {
    if (toolArgs?.savePath) {
      const abs = path.resolve(toolArgs.savePath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(res.data, 'base64'));
      return [
        { type: 'text', text: `Saved screenshot (tabId=${res.tabId}) to ${abs}` },
        { type: 'image', data: res.data, mimeType: res.mimeType || 'image/png' }
      ];
    }
    return [
      { type: 'text', text: `Captured screenshot from tabId=${res.tabId}` },
      { type: 'image', data: res.data, mimeType: res.mimeType || 'image/png' }
    ];
  }

  if (toolName === 'chrome_snapshot' && typeof res?.snapshot === 'string') {
    return [{ type: 'text', text: res.snapshot }];
  }

  if (typeof res?.snapshot === 'string') {
    const { snapshot, ...meta } = res;
    return [{ type: 'text', text: `${JSON.stringify(meta)}\n\n${snapshot}` }];
  }

  return [{ type: 'text', text: JSON.stringify(res, null, 2) }];
}

// ---------------------------------------------------------------------------
// CLI Mode (`node mcp-server.mjs --cli <rpcMethod> [jsonParams]`)
// ---------------------------------------------------------------------------
const cliArgs = process.argv.slice(2);
if (cliArgs[0] === '--cli') {
  const rpcMethod = cliArgs[1] || 'status';
  const rpcParams = cliArgs[2] ? JSON.parse(cliArgs[2]) : {};
  try {
    const out = await forwardRpcToLeader(rpcMethod, rpcParams, 15000);
    if (rpcMethod === 'session_end') {
      markBrowserTurnActive(false);
    }
    console.log(JSON.stringify(out, null, 2));
    process.exit(0);
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Standard MCP Stdio Mode
// ---------------------------------------------------------------------------
const hub = new BridgeHub();
const hubInitPromise = hub.tryBecomeLeader();

function sendMcp(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

const rl = readline.createInterface({
  input: process.stdin,
  terminal: false
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (msg.method === 'initialize') {
    sendMcp({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: {
          name: 'agy-chrome',
          version: '1.1.1'
        }
      }
    });
    return;
  }

  if (msg.method === 'notifications/initialized' || msg.method?.startsWith('notifications/')) {
    return;
  }

  if (msg.method === 'ping') {
    sendMcp({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (msg.method === 'tools/list') {
    sendMcp({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: TOOLS }
    });
    return;
  }

  if (msg.method === 'resources/list') {
    sendMcp({ jsonrpc: '2.0', id: msg.id, result: { resources: [] } });
    return;
  }

  if (msg.method === 'resources/templates/list') {
    sendMcp({ jsonrpc: '2.0', id: msg.id, result: { resourceTemplates: [] } });
    return;
  }

  if (msg.method === 'prompts/list') {
    sendMcp({ jsonrpc: '2.0', id: msg.id, result: { prompts: [] } });
    return;
  }

  if (msg.method === 'tools/call') {
    await hubInitPromise;
    const toolName = msg.params?.name;
    const toolArgs = msg.params?.arguments || {};

    try {
      let result;

      if (toolName === 'chrome_status') {
        const ping = await hub.call('hub_ping', {}, 4000);
        if (!ping.extensionConnected) {
          result = ping;
        } else {
          result = await hub.call('status', toolArgs, 8000);
        }
      } else if (toolName === 'chrome_cdp') {
        markBrowserTurnActive(true, { tool: toolName });
        result = await hub.call(
          'cdp',
          {
            tabId: toolArgs.tabId,
            cdpMethod: toolArgs.method,
            cdpParams: toolArgs.params || {}
          },
          25000
        );
      } else if (TOOL_TO_RPC[toolName]) {
        const rpcMethod = TOOL_TO_RPC[toolName];
        if (rpcMethod === 'session_end') {
          result = await hub.call('session_end', toolArgs, 10000);
          markBrowserTurnActive(false, { tool: toolName });
        } else {
          if (rpcMethod !== 'list_tabs') {
            markBrowserTurnActive(true, { tool: toolName });
          }
          result = await hub.call(rpcMethod, toolArgs, 25000);
        }
      } else {
        throw new Error(`Unknown MCP tool: ${toolName}`);
      }

      sendMcp({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: formatToolResponse(toolName, result, toolArgs)
        }
      });
    } catch (err) {
      const rawMsg = err?.message || String(err);
      const isUserCancel = err?.code === 'USER_INTERRUPTED' || rawMsg.includes('USER_INTERRUPTED');
      if (isUserCancel) {
        markBrowserTurnActive(false, { interruptedByUser: true });
      }
      sendMcp({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: isUserCancel
                ? 'Browser control was stopped in the Antigravity Chrome extension (user clicked Cancel on the debugging banner). Do NOT retry automatically; summarize naturally to the user and ask before resuming.'
                : `Error: ${rawMsg}`
            }
          ]
        }
      });
      return;
    }
  }

  if (msg.id !== undefined) {
    sendMcp({
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: -32601,
        message: `Method not found: ${msg.method}`
      }
    });
  }
});

rl.on('close', () => {
  process.exit(0);
});
