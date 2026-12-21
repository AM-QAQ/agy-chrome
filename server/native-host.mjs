#!/usr/bin/env node
/**
 * Chrome Native Messaging Host (`com.antigravity.chrome`)
 * Launched automatically by Google Chrome when the `Antigravity` extension connects.
 * Framing: 4-byte little-endian uint32 byte length + UTF-8 JSON payload on stdin/stdout.
 *
 * Role:
 * - If 127.0.0.1:38472 is free, becomes the BridgeHub leader directly.
 * - If an MCP server already bound 127.0.0.1:38472, connects to it as an authenticated
 *   local WebSocket relay and promotes itself automatically if that leader exits.
 */

import { BridgeHub, connectWsRelayToLeader } from './bridge-hub.mjs';

class NativeStdioTransport {
  constructor() {
    this.alive = true;
    this.meta = { transport: 'nativeMessaging', connectedAt: Date.now() };
    this.inBuffer = Buffer.alloc(0);
    this.onJson = null;
    this.onClose = null;

    process.stdin.on('data', (chunk) => this.#onData(chunk));
    process.stdin.on('end', () => this.#handleClose());
    process.stdin.on('error', () => this.#handleClose());
  }

  sendJson(obj) {
    if (!this.alive) return;
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32LE(body.length, 0);
    process.stdout.write(Buffer.concat([header, body]));
  }

  #onData(chunk) {
    this.inBuffer = Buffer.concat([this.inBuffer, chunk]);
    while (this.inBuffer.length >= 4) {
      const msgLen = this.inBuffer.readUInt32LE(0);
      if (msgLen > 64 * 1024 * 1024) {
        // Corrupt frame guard
        process.exit(1);
      }
      if (this.inBuffer.length < 4 + msgLen) return;

      const jsonBuf = this.inBuffer.subarray(4, 4 + msgLen);
      this.inBuffer = this.inBuffer.subarray(4 + msgLen);

      try {
        const parsed = JSON.parse(jsonBuf.toString('utf8'));
        if (this.onJson) this.onJson(parsed);
      } catch {}
    }
  }

  #handleClose() {
    if (!this.alive) return;
    this.alive = false;
    if (this.onClose) this.onClose();
    process.exit(0);
  }
}

const nativeTransport = new NativeStdioTransport();
const hub = new BridgeHub();
let relayWs = null;
let lastHelloMsg = null;

async function ensureUpstreamRouting() {
  const becameLeader = await hub.tryBecomeLeader();
  if (becameLeader) {
    relayWs = null;
    hub.attachDirectTransport(nativeTransport);
    if (lastHelloMsg) {
      hub.handleIncomingExtensionPayload(nativeTransport, lastHelloMsg);
    }
    return;
  }

  // Another process (e.g. mcp-server.mjs) already holds 127.0.0.1:38472 -> relay into it
  try {
    relayWs = await connectWsRelayToLeader({
      onMessage: (text) => {
        try {
          nativeTransport.sendJson(JSON.parse(text));
        } catch {}
      },
      onClose: () => {
        relayWs = null;
        setTimeout(() => ensureUpstreamRouting(), 500);
      }
    });
    if (lastHelloMsg) {
      relayWs.sendJson(lastHelloMsg);
    }
  } catch {
    relayWs = null;
    setTimeout(() => ensureUpstreamRouting(), 1000);
  }
}

nativeTransport.onJson = (msg) => {
  if (msg?.type === 'hello') {
    lastHelloMsg = msg;
  }
  if (hub.isLeader) {
    hub.handleIncomingExtensionPayload(nativeTransport, msg);
  } else if (relayWs && relayWs.alive) {
    if (msg?.type === 'ping') {
      nativeTransport.sendJson({ type: 'pong', ts: Date.now() });
    }
    try {
      relayWs.sendJson(msg);
    } catch {}
  }
};

await ensureUpstreamRouting();
