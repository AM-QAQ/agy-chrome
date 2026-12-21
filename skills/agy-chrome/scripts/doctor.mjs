#!/usr/bin/env node
/**
 * `agy-chrome` All-in-One Environment & Connectivity Doctor
 * Usage:
 *   node skills/agy-chrome/scripts/doctor.mjs
 *   node skills/agy-chrome/scripts/doctor.mjs --json
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXTENSION_DIR,
  EXTENSION_ID,
  HUB_HOST,
  HUB_PORT,
  NATIVE_HOST_NAME,
  PLUGIN_ROOT,
  RUNTIME_FILE
} from '../../../server/constants.mjs';
import { forwardRpcToLeader } from '../../../server/bridge-hub.mjs';

const wantJson = process.argv.includes('--json');

function getChromeUserDataDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'User Data');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  }
  return path.join(os.homedir(), '.config', 'google-chrome');
}

function checkChromeRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execSync('tasklist /FI "IMAGENAME eq chrome.exe" /NH', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return out.toLowerCase().includes('chrome.exe');
    }
    const out = execSync('ps -ax', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return /Google Chrome|chromium|chrome/i.test(out);
  } catch {
    return false;
  }
}

function checkRemoteDebuggingPortBannerConflict(userDataDir) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  if (!fs.existsSync(portFile)) {
    return { devToolsActivePortPresent: false, path: portFile };
  }
  const stat = fs.statSync(portFile);
  return {
    devToolsActivePortPresent: true,
    path: portFile,
    modifiedAt: stat.mtime.toISOString(),
    hint: 'Turn off chrome://inspect/#remote-debugging (or click "在设置中关闭" on Chrome\'s automation banner) so Chrome stops showing "自动测试软件正在控制 Chrome".'
  };
}

function checkExtensionInstalledInProfiles(userDataDir) {
  const matches = [];
  if (!fs.existsSync(userDataDir)) {
    return { installed: false, profiles: matches };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(userDataDir, { withFileTypes: true });
  } catch {
    return { installed: false, profiles: matches };
  }

  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue;
    if (dirent.name !== 'Default' && !dirent.name.startsWith('Profile ')) continue;

    for (const prefFile of ['Secure Preferences', 'Preferences']) {
      const p = path.join(userDataDir, dirent.name, prefFile);
      if (!fs.existsSync(p)) continue;
      try {
        const json = JSON.parse(fs.readFileSync(p, 'utf8'));
        const settings = json?.extensions?.settings || {};
        for (const [id, info] of Object.entries(settings)) {
          const extPath = String(info?.path || '');
          const extName = String(info?.manifest?.name || '');
          if (
            id === EXTENSION_ID ||
            extPath.toLowerCase().includes('agy-chrome') ||
            (extName === 'Antigravity' && info?.location === 4)
          ) {
            if (!matches.some((m) => m.profile === dirent.name && m.id === id)) {
              matches.push({
                profile: dirent.name,
                id,
                enabled: info?.state === 1 || info?.disable_reasons === undefined || (Array.isArray(info?.disable_reasons) && info.disable_reasons.length === 0),
                path: extPath
              });
            }
          }
        }
      } catch {}
    }
  }

  return {
    installed: matches.length > 0,
    expectedExtensionId: EXTENSION_ID,
    extensionDir: EXTENSION_DIR,
    profiles: matches
  };
}

function checkNativeHostRegistration() {
  if (process.platform === 'win32') {
    const regKey = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`;
    try {
      const out = execSync(`reg query "${regKey}" /ve`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const match = out.match(/REG_SZ\s+(.+)$/m);
      const manifestPath = match ? match[1].trim() : '';
      const exists = manifestPath ? fs.existsSync(manifestPath) : false;
      let allowedOriginsOk = false;
      if (exists) {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        allowedOriginsOk = Array.isArray(m.allowed_origins) && m.allowed_origins.includes(`chrome-extension://${EXTENSION_ID}/`);
      }
      return {
        registered: exists && allowedOriginsOk,
        registryKey: regKey,
        manifestPath,
        manifestExists: exists,
        allowedOriginsOk
      };
    } catch {
      return {
        registered: false,
        registryKey: regKey,
        manifestPath: null
      };
    }
  }

  const manifestDir =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')
      : path.join(os.homedir(), '.config', 'google-chrome', 'NativeMessagingHosts');
  const manifestPath = path.join(manifestDir, `${NATIVE_HOST_NAME}.json`);
  const exists = fs.existsSync(manifestPath);
  return {
    registered: exists,
    manifestPath
  };
}

async function checkLiveHub() {
  try {
    const healthResp = await fetch(`http://${HUB_HOST}:${HUB_PORT}/health`, {
      signal: AbortSignal.timeout(2000)
    });
    const health = await healthResp.json();
    let liveStatus = null;
    if (health.extensionConnected) {
      liveStatus = await forwardRpcToLeader('status', {}, 3000).catch((e) => ({ error: e.message }));
    }
    return {
      hubListening: true,
      endpoint: `${HUB_HOST}:${HUB_PORT}`,
      ...health,
      liveStatus
    };
  } catch {
    return {
      hubListening: false,
      endpoint: `${HUB_HOST}:${HUB_PORT}`,
      runtimeFileExists: fs.existsSync(RUNTIME_FILE)
    };
  }
}

const userDataDir = getChromeUserDataDir();
const report = {
  pluginRoot: PLUGIN_ROOT,
  chromeRunning: checkChromeRunning(),
  remoteDebuggingConflict: checkRemoteDebuggingPortBannerConflict(userDataDir),
  extension: checkExtensionInstalledInProfiles(userDataDir),
  nativeHost: checkNativeHostRegistration(),
  bridge: await checkLiveHub()
};

if (wantJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log('=== agy-chrome Diagnostic Report ===');
  console.log(`Plugin Root          : ${report.pluginRoot}`);
  console.log(`Chrome Running       : ${report.chromeRunning ? 'YES' : 'NO'}`);
  console.log(
    `Native Host (${NATIVE_HOST_NAME}): ${report.nativeHost.registered ? 'REGISTERED' : 'NOT REGISTERED'}${
      report.nativeHost.manifestPath ? ` (${report.nativeHost.manifestPath})` : ''
    }`
  );
  console.log(
    `Unpacked Extension   : ${
      report.extension.installed
        ? `INSTALLED (${report.extension.profiles.map((p) => `${p.profile}:${p.id}`).join(', ')})`
        : `NOT LOADED YET -> load "${EXTENSION_DIR}" in chrome://extensions`
    }`
  );
  console.log(
    `Bridge Hub (${HUB_HOST}:${HUB_PORT}): ${
      report.bridge.hubListening
        ? `ONLINE (extensionConnected=${report.bridge.extensionConnected})`
        : 'STANDBY (starts automatically on Chrome connect or first MCP call)'
    }`
  );
  if (report.remoteDebuggingConflict.devToolsActivePortPresent && report.chromeRunning) {
    console.log(
      `[Tip] DevToolsActivePort detected (${report.remoteDebuggingConflict.path}).\n` +
        `      Click "在“设置”中关闭" on Chrome's "自动测试软件正在控制 Chrome" bar to disable legacy remote-debugging!`
    );
  }
}
