#!/usr/bin/env bash
set -euo pipefail

PLUGIN_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_PARENT="$(dirname "${PLUGIN_ROOT}")"
PLUGIN_DIR_NAME="$(basename "${PLUGIN_ROOT}")"
HOST_NAME="com.antigravity.chrome"

if [[ "$(uname -s)" == "Darwin" ]]; then
  NM_FILE="${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts/${HOST_NAME}.json"
else
  NM_FILE="${HOME}/.config/google-chrome/NativeMessagingHosts/${HOST_NAME}.json"
fi
rm -f "${NM_FILE}"

PLUGINS_JSON="${HOME}/.gemini/config/plugins.json"
if [[ -f "${PLUGINS_JSON}" ]] && command -v node >/dev/null 2>&1; then
  node -e '
const fs = require("node:fs");
const p = process.argv[1];
const parentDir = process.argv[2];
const dirName = process.argv[3];
try {
  const doc = JSON.parse(fs.readFileSync(p, "utf8"));
  if (Array.isArray(doc.entries)) {
    doc.entries = doc.entries.filter(
      (e) => !(e.path === parentDir && Array.isArray(e.include_only) && e.include_only.includes(dirName))
    );
    if (doc.entries.length === 0 && !doc.inherits) fs.unlinkSync(p);
    else fs.writeFileSync(p, JSON.stringify(doc, null, 2) + "\n", "utf8");
  }
} catch {}
' "${PLUGINS_JSON}" "${PLUGIN_PARENT}" "${PLUGIN_DIR_NAME}"
fi

echo "[OK] Unregistered ${HOST_NAME} and removed plugin registration."
