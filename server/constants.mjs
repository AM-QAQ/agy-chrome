import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PLUGIN_ROOT = path.resolve(__dirname, '..');
export const EXTENSION_DIR = path.join(PLUGIN_ROOT, 'extension');
export const EXTENSION_ID = 'mflbbnkdoeaolomijpgjfnckhpljgion';
export const NATIVE_HOST_NAME = 'com.antigravity.chrome';

export const HUB_HOST = '127.0.0.1';
export const HUB_PORT = Number(process.env.AGY_CHROME_PORT || 38472);

export const STATE_DIR =
  process.env.AGY_CHROME_STATE_DIR ||
  path.join(os.homedir(), '.gemini', 'antigravity', 'agy-chrome');

export const TOKEN_FILE = path.join(STATE_DIR, 'bridge.token');
export const RUNTIME_FILE = path.join(STATE_DIR, 'runtime.json');
export const ACTIVE_TURN_FILE = path.join(STATE_DIR, 'active-turn.json');

export function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

export function getOrCreateBridgeToken() {
  ensureStateDir();
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
  } catch {}
  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(TOKEN_FILE, token, { encoding: 'utf8', mode: 0o600 });
  return token;
}

export function markBrowserTurnActive(active, extra = {}) {
  try {
    ensureStateDir();
    fs.writeFileSync(
      ACTIVE_TURN_FILE,
      JSON.stringify({
        active: Boolean(active),
        updatedAt: Date.now(),
        ...extra
      }),
      { encoding: 'utf8', mode: 0o600 }
    );
  } catch {}
}

export function readActiveTurnState() {
  try {
    if (!fs.existsSync(ACTIVE_TURN_FILE)) return { active: false };
    return JSON.parse(fs.readFileSync(ACTIVE_TURN_FILE, 'utf8'));
  } catch {
    return { active: false };
  }
}
