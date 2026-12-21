#!/usr/bin/env node
/**
 * Antigravity `Stop` Lifecycle Hook for `agy-chrome`
 * Automatically detaches Chrome's native debugging banner ("“Antigravity”已开始调试此浏览器")
 * and closes temporary agent tabs at the end of a turn.
 *
 * Fast path: If no browser tool ran during this turn, exits in <10ms without network I/O.
 */

import { forwardRpcToLeader } from '../server/bridge-hub.mjs';
import { markBrowserTurnActive, readActiveTurnState } from '../server/constants.mjs';

async function readStdinJson() {
  return new Promise((resolve) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
    });
    process.stdin.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    });
    process.stdin.on('error', () => resolve({}));
  });
}

await readStdinJson();

const turnState = readActiveTurnState();
if (turnState.active) {
  try {
    await forwardRpcToLeader(
      'session_end',
      {
        detachBanner: true,
        closeTemporaryTabs: true
      },
      3500
    );
  } catch {
    // Ignore if Chrome or BridgeHub already closed
  } finally {
    markBrowserTurnActive(false, { endedBy: 'stop_hook' });
  }
}

// Per Antigravity Stop hook contract: any decision other than "continue" allows the turn to finish cleanly.
process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
