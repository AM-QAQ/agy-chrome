import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import {
  EXTENSION_DIR,
  EXTENSION_ID,
  HUB_HOST,
  HUB_PORT,
  RUNTIME_FILE,
  ensureStateDir,
  getOrCreateBridgeToken
} from './constants.mjs';

const BRIDGE_TOKEN = getOrCreateBridgeToken();

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency RFC 6455 WebSocket Frame Codec (Server + Client)
// ---------------------------------------------------------------------------
export function encodeWsFrame(opcode, payloadBuf, maskClient = false) {
  const len = payloadBuf.length;
  const maskBit = maskClient ? 0x80 : 0x00;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen = 4;
  else if (len >= 65536) headerLen = 10;

  const maskKey = maskClient ? crypto.randomBytes(4) : null;
  const header = Buffer.alloc(headerLen + (maskClient ? 4 : 0));
  header[0] = 0x80 | opcode;

  let maskOffset = 2;
  if (len < 126) {
    header[1] = maskBit | len;
  } else if (len < 65536) {
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
    maskOffset = 4;
  } else {
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    maskOffset = 10;
  }

  let body = payloadBuf;
  if (maskClient && maskKey) {
    maskKey.copy(header, maskOffset);
    body = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) {
      body[i] = payloadBuf[i] ^ maskKey[i & 3];
    }
  }

  return Buffer.concat([header, body]);
}

export class RawWsSocket {
  constructor(socket, { maskOutgoing = false } = {}) {
    this.socket = socket;
    this.maskOutgoing = maskOutgoing;
    this.buffer = Buffer.alloc(0);
    this.alive = true;
    this.meta = {};
    this.onMessage = null;
    this.onClose = null;

    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('close', () => {
      if (!this.alive) return;
      this.alive = false;
      if (this.onClose) this.onClose();
    });
    socket.on('error', () => {
      this.alive = false;
      try { socket.destroy(); } catch {}
    });
  }

  sendJson(obj) {
    if (!this.alive) throw new Error('WebSocket transport is closed');
    const buf = Buffer.from(JSON.stringify(obj), 'utf8');
    this.socket.write(encodeWsFrame(0x1, buf, this.maskOutgoing));
  }

  close() {
    if (!this.alive) return;
    this.alive = false;
    try {
      this.socket.end(encodeWsFrame(0x8, Buffer.alloc(0), this.maskOutgoing));
    } catch {}
  }

  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let offset = 2;
      let payloadLen = second & 0x7f;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }

      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        this.alive = false;
        try {
          this.socket.end(encodeWsFrame(0x8, Buffer.alloc(0), this.maskOutgoing));
        } catch {}
        if (this.onClose) this.onClose();
        return;
      } else if (opcode === 0x9) {
        try {
          this.socket.write(encodeWsFrame(0x0a, payload, this.maskOutgoing));
        } catch {}
      } else if (opcode === 0x1) {
        if (this.onMessage) this.onMessage(payload.toString('utf8'));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// BridgeHub: Coordinates MCP servers, Stop hooks, Native Host & Chrome Extension
// ---------------------------------------------------------------------------
export class BridgeHub {
  constructor() {
    this.isLeader = false;
    this.httpServer = null;
    /** @type {{ sendJson: (obj: any) => void, alive: boolean, meta: any } | null} */
    this.extTransport = null;
    this.pendingRpc = new Map();
    this.waiters = [];
    this.lastCancelEvent = null;
  }

  attachDirectTransport(transport) {
    this.extTransport = transport;
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.resolve(transport);
    }
  }

  detachDirectTransport(transport) {
    if (this.extTransport === transport) {
      this.extTransport = null;
      for (const [, p] of this.pendingRpc) {
        clearTimeout(p.timer);
        p.reject(new Error('Antigravity Chrome extension disconnected during RPC.'));
      }
      this.pendingRpc.clear();
    }
  }

  handleIncomingExtensionPayload(transport, msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'hello') {
      transport.meta = {
        extensionId: msg.extensionId || EXTENSION_ID,
        name: msg.name || 'Antigravity',
        version: msg.version || '1.0.0',
        transport: msg.transport || transport.meta?.transport || 'unknown',
        connectedAt: Date.now()
      };
      this.#writeRuntimeInfo();
      return;
    }

    if (msg.type === 'ping') {
      if (msg.extensionId && transport.meta) {
        transport.meta.extensionId = msg.extensionId;
      }
      try {
        transport.sendJson({ type: 'pong', ts: Date.now() });
      } catch {}
      return;
    }

    if (msg.type === 'event' && msg.event === 'canceled_by_user') {
      this.lastCancelEvent = msg.timestamp || Date.now();
      return;
    }

    if (msg.type === 'rpc_result' && msg.id) {
      const pending = this.pendingRpc.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingRpc.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error);
        if (msg.code) err.code = msg.code;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  #writeRuntimeInfo() {
    if (!this.isLeader) return;
    try {
      ensureStateDir();
      fs.writeFileSync(
        RUNTIME_FILE,
        JSON.stringify(
          {
            host: HUB_HOST,
            port: HUB_PORT,
            pid: process.pid,
            extensionConnected: Boolean(this.extTransport && this.extTransport.alive),
            extensionMeta: this.extTransport?.meta || null,
            updatedAt: Date.now()
          },
          null,
          2
        ),
        { encoding: 'utf8', mode: 0o600 }
      );
    } catch {}
  }

  async tryBecomeLeader() {
    if (this.isLeader) return true;

    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => this.#handleHttp(req, res));

      srv.on('upgrade', (req, socket) => {
        const urlObj = new URL(req.url || '/', `http://${HUB_HOST}:${HUB_PORT}`);
        const origin = req.headers.origin || '';
        const isNativeRelay =
          urlObj.pathname === '/ws' &&
          urlObj.searchParams.get('role') === 'native-host' &&
          req.headers['x-agy-token'] === BRIDGE_TOKEN;
        const isChromeExtension =
          urlObj.pathname === '/ws' && origin.startsWith('chrome-extension://');

        if (!isNativeRelay && !isChromeExtension) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }

        const key = req.headers['sec-websocket-key'];
        if (!key) {
          socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
          socket.destroy();
          return;
        }

        const accept = crypto
          .createHash('sha1')
          .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
          .digest('base64');

        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );

        const wsConn = new RawWsSocket(socket, { maskOutgoing: false });
        wsConn.meta = {
          transport: isNativeRelay ? 'nativeMessagingRelay' : 'websocket',
          connectedAt: Date.now()
        };
        wsConn.onMessage = (text) => {
          try {
            this.handleIncomingExtensionPayload(wsConn, JSON.parse(text));
          } catch {}
        };
        wsConn.onClose = () => {
          this.detachDirectTransport(wsConn);
          this.#writeRuntimeInfo();
        };

        this.attachDirectTransport(wsConn);
        this.#writeRuntimeInfo();
      });

      srv.once('error', () => {
        resolve(false);
      });

      srv.listen(HUB_PORT, HUB_HOST, () => {
        this.httpServer = srv;
        this.isLeader = true;
        this.#writeRuntimeInfo();
        resolve(true);
      });
    });
  }

  async #waitForExtension(timeoutMs = 4500) {
    if (this.extTransport && this.extTransport.alive) {
      return this.extTransport;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(
          new Error(
            `Antigravity Chrome extension is not connected to BridgeHub (${HUB_HOST}:${HUB_PORT}). ` +
              `Ensure Google Chrome is open and the unpacked extension at "${EXTENSION_DIR}" is loaded and enabled in chrome://extensions (run doctor.mjs to diagnose).`
          )
        );
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  async callLocal(method, params = {}, timeoutMs = 25000) {
    if (method === 'hub_ping') {
      return {
        hubOnline: true,
        pid: process.pid,
        extensionConnected: Boolean(this.extTransport && this.extTransport.alive),
        extensionMeta: this.extTransport?.meta || null,
        lastCancelEvent: this.lastCancelEvent
      };
    }

    const transport = await this.#waitForExtension(4500);
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for Chrome extension '${method}'`));
      }, timeoutMs);

      this.pendingRpc.set(id, { resolve, reject, timer });
      try {
        transport.sendJson({ type: 'rpc', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  #handleHttp(req, res) {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          pid: process.pid,
          extensionConnected: Boolean(this.extTransport && this.extTransport.alive),
          extensionMeta: this.extTransport?.meta || null
        })
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/rpc') {
      if (req.headers['x-agy-token'] !== BRIDGE_TOKEN) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid bridge token' }));
        return;
      }

      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', async () => {
        try {
          const { method, params, timeoutMs } = JSON.parse(raw || '{}');
          const result = await this.callLocal(method, params || {}, timeoutMs || 25000);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: false,
              error: err?.message || String(err),
              code: err?.code || undefined
            })
          );
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  }

  async call(method, params = {}, timeoutMs = 25000) {
    if (this.isLeader) {
      return this.callLocal(method, params, timeoutMs);
    }

    try {
      return await forwardRpcToLeader(method, params, timeoutMs);
    } catch (err) {
      const msg = String(err?.message || err);
      if (err?.code === 'ECONNREFUSED' || msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
        const promoted = await this.tryBecomeLeader();
        if (promoted) {
          return this.callLocal(method, params, timeoutMs);
        }
      }
      throw err;
    }
  }
}

export async function forwardRpcToLeader(method, params = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs + 2000);
  try {
    const resp = await fetch(`http://${HUB_HOST}:${HUB_PORT}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-agy-token': BRIDGE_TOKEN
      },
      body: JSON.stringify({ method, params, timeoutMs }),
      signal: controller.signal
    });
    const payload = await resp.json();
    if (!payload.ok) {
      const err = new Error(payload.error || `Bridge RPC failed (${resp.status})`);
      if (payload.code) err.code = payload.code;
      throw err;
    }
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

export function connectWsRelayToLeader({ onMessage, onClose }) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: HUB_HOST,
      port: HUB_PORT,
      path: '/ws?role=native-host',
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        'x-agy-token': BRIDGE_TOKEN
      }
    });

    req.once('upgrade', (_res, socket) => {
      const ws = new RawWsSocket(socket, { maskOutgoing: true });
      ws.onMessage = onMessage;
      ws.onClose = onClose;
      resolve(ws);
    });

    req.once('response', (res) => {
      reject(new Error(`Unexpected HTTP ${res.statusCode} when upgrading native-host relay`));
    });

    req.once('error', (err) => {
      reject(err);
    });

    req.end();
  });
}
