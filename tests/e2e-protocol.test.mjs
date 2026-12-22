import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createMcpHarness(env) {
  const mcp = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp-server.mjs')], { env });
  const pending = new Map();
  let buf = '';

  mcp.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        const obj = JSON.parse(line);
        const r = pending.get(obj.id);
        if (r) {
          pending.delete(obj.id);
          r(obj);
        }
      }
    }
  });

  const call = (id, method, params = {}) =>
    new Promise((resolve) => {
      pending.set(id, resolve);
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  return { proc: mcp, call };
}

function createNativeHostHarness(env, onRpc) {
  const nh = spawn(process.execPath, [path.join(ROOT, 'server', 'native-host.mjs')], { env });
  let buf = Buffer.alloc(0);

  const send = (obj) => {
    const b = Buffer.from(JSON.stringify(obj), 'utf8');
    const h = Buffer.allocUnsafe(4);
    h.writeUInt32LE(b.length, 0);
    nh.stdin.write(Buffer.concat([h, b]));
  };

  nh.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
      buf = buf.subarray(4 + len);
      if (msg.type === 'rpc') {
        onRpc(msg, send);
      }
    }
  });

  return { proc: nh, send };
}

test('1. MCP Leader -> Native Host Relay -> Interaction -> Stop Hook & Idle Fast-Path', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chrome-t1-'));
  const env = { ...process.env, AGY_CHROME_PORT: '38496', AGY_CHROME_STATE_DIR: tmpState };

  const mcp = createMcpHarness(env);
  let sessionEndCount = 0;

  const nh = createNativeHostHarness(env, (msg, send) => {
    if (msg.method === 'session_start') {
      send({
        type: 'rpc_result',
        id: msg.id,
        result: { ok: true, groupId: 77, title: `💬 ${msg.params.title}`, color: 'pink', debuggerBannerActive: true }
      });
    } else if (msg.method === 'snapshot') {
      send({
        type: 'rpc_result',
        id: msg.id,
        result: { tabId: 10, snapshot: 'Page [tabId=10]: Demo\nURL: https://example.com\n---\n[1] button "Continue"' }
      });
    } else if (msg.method === 'click') {
      send({
        type: 'rpc_result',
        id: msg.id,
        result: { ok: true, tabId: 10, clickedAt: { x: 100, y: 200 }, snapshot: 'Page [tabId=10]: Next\nURL: https://example.com/next\n---\n[1] textbox "Email"' }
      });
    } else if (msg.method === 'session_end') {
      sessionEndCount++;
      send({
        type: 'rpc_result',
        id: msg.id,
        result: { ok: true, detachedTabs: [10], closedTabIds: [11] }
      });
    }
  });

  try {
    const initRes = await mcp.call(1, 'initialize', { protocolVersion: '2024-11-05' });
    assert.equal(initRes.result.serverInfo.name, 'agy-chrome');

    const pingRes = await mcp.call(2, 'ping');
    assert.deepEqual(pingRes.result, {});

    const resList = await mcp.call(201, 'resources/list');
    assert.deepEqual(resList.result, { resources: [] });

    const unknownMethod = await mcp.call(202, 'custom/nonexistent');
    assert.equal(unknownMethod.error.code, -32601);

    const toolsRes = await mcp.call(3, 'tools/list');
    assert.equal(toolsRes.result.tools.length, 20);
    for (const tool of toolsRes.result.tools) {
      assert.ok(tool.name.startsWith('chrome_'));
      assert.equal(tool.inputSchema.type, 'object');
    }

    await new Promise((r) => setTimeout(r, 200));
    nh.send({
      type: 'hello',
      transport: 'nativeMessaging',
      extensionId: 'mflbbnkdoeaolomijpgjfnckhpljgion',
      name: 'Antigravity',
      version: '1.0.0'
    });
    await new Promise((r) => setTimeout(r, 150));

    const startCall = await mcp.call(4, 'tools/call', {
      name: 'chrome_session_start',
      arguments: { title: 'E2E Check' }
    });
    assert.equal(Boolean(startCall.result.isError), false);
    assert.ok(startCall.result.content[0].text.includes('💬 E2E Check'));

    const clickCall = await mcp.call(5, 'tools/call', {
      name: 'chrome_click',
      arguments: { tabId: 10, ref: 1, includeSnapshot: true }
    });
    assert.ok(clickCall.result.content[0].text.includes('[1] textbox "Email"'));

    // Active turn Stop hook triggers session_end
    const hookOut = await new Promise((resolve) => {
      const hk = spawn(process.execPath, [path.join(ROOT, 'scripts', 'stop-hook.mjs')], { env });
      let out = '';
      hk.stdout.on('data', (d) => { out += d.toString('utf8'); });
      hk.on('close', () => resolve(out.trim()));
      hk.stdin.end(JSON.stringify({ conversationId: 'c1', terminationReason: 'NO_TOOL_CALL' }));
    });
    assert.equal(hookOut, '{"decision":"allow"}');
    assert.equal(sessionEndCount, 1);

    // Subsequent idle Stop hook takes fast-path without calling session_end
    const idleOut = await new Promise((resolve) => {
      const hk = spawn(process.execPath, [path.join(ROOT, 'scripts', 'stop-hook.mjs')], { env });
      let out = '';
      hk.stdout.on('data', (d) => { out += d.toString('utf8'); });
      hk.on('close', () => resolve(out.trim()));
      hk.stdin.end(JSON.stringify({ conversationId: 'c1', terminationReason: 'NO_TOOL_CALL' }));
    });
    assert.equal(idleOut, '{"decision":"allow"}');
    assert.equal(sessionEndCount, 1);
  } finally {
    mcp.proc.kill();
    nh.proc.kill();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

test('2. Native Host Leader First -> MCP Follower HTTP Forwarding & User Cancel Handling', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chrome-t2-'));
  const env = { ...process.env, AGY_CHROME_PORT: '38497', AGY_CHROME_STATE_DIR: tmpState };

  // Start Native Host FIRST (simulating Chrome already running before MCP server starts)
  const nh = createNativeHostHarness(env, (msg, send) => {
    if (msg.method === 'status') {
      send({
        type: 'rpc_result',
        id: msg.id,
        result: { ok: true, transport: 'nativeMessaging', extensionName: 'Antigravity' }
      });
    } else if (msg.method === 'click') {
      send({
        type: 'rpc_result',
        id: msg.id,
        error: 'USER_INTERRUPTED: clicked Cancel',
        code: 'USER_INTERRUPTED'
      });
    }
  });

  await new Promise((r) => setTimeout(r, 250));
  nh.send({
    type: 'hello',
    transport: 'nativeMessaging',
    extensionId: 'mflbbnkdoeaolomijpgjfnckhpljgion',
    name: 'Antigravity',
    version: '1.0.0'
  });

  const mcp = createMcpHarness(env);

  try {
    await mcp.call(1, 'initialize', { protocolVersion: '2024-11-05' });

    const statusRes = await mcp.call(2, 'tools/call', { name: 'chrome_status', arguments: {} });
    assert.equal(Boolean(statusRes.result.isError), false);
    assert.ok(statusRes.result.content[0].text.includes('"transport": "nativeMessaging"'));

    const cancelRes = await mcp.call(3, 'tools/call', {
      name: 'chrome_click',
      arguments: { tabId: 5, ref: 2 }
    });
    assert.equal(cancelRes.result.isError, true);
    assert.ok(cancelRes.result.content[0].text.includes('Browser control was stopped in the Antigravity Chrome extension'));
  } finally {
    mcp.proc.kill();
    nh.proc.kill();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});
