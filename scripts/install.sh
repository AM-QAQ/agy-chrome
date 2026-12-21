#!/usr/bin/env bash
set -euo pipefail

PLUGIN_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_PARENT="$(dirname "${PLUGIN_ROOT}")"
PLUGIN_DIR_NAME="$(basename "${PLUGIN_ROOT}")"
EXTENSION_DIR="${PLUGIN_ROOT}/extension"
NATIVE_HOST_SCRIPT="${PLUGIN_ROOT}/server/native-host.mjs"
EXTENSION_ID="mflbbnkdoeaolomijpgjfnckhpljgion"
HOST_NAME="com.antigravity.chrome"

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: node (>=20) not found on PATH." >&2
  exit 1
fi

STATE_DIR="${HOME}/.gemini/antigravity/agy-chrome"
mkdir -p "${STATE_DIR}"

WRAPPER_SH="${STATE_DIR}/native-host.sh"
cat > "${WRAPPER_SH}" <<EOF
#!/usr/bin/env bash
exec "${NODE_BIN}" "${NATIVE_HOST_SCRIPT}" "\$@"
EOF
chmod +x "${WRAPPER_SH}"

if [[ "$(uname -s)" == "Darwin" ]]; then
  NM_DIR="${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts"
else
  NM_DIR="${HOME}/.config/google-chrome/NativeMessagingHosts"
fi
mkdir -p "${NM_DIR}"

MANIFEST_PATH="${NM_DIR}/${HOST_NAME}.json"
cat > "${MANIFEST_PATH}" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "Google Antigravity Host Chrome Native Messaging Bridge",
  "path": "${WRAPPER_SH}",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://${EXTENSION_ID}/"
  ]
}
EOF

echo "[OK] Wrote Native Messaging manifest: ${MANIFEST_PATH}"

CONFIG_DIR="${HOME}/.gemini/config"
mkdir -p "${CONFIG_DIR}"
PLUGINS_JSON="${CONFIG_DIR}/plugins.json"

"${NODE_BIN}" -e '
const fs = require("node:fs");
const p = process.argv[1];
const parentDir = process.argv[2];
const dirName = process.argv[3];
let doc = { entries: [] };
if (fs.existsSync(p)) {
  try { doc = JSON.parse(fs.readFileSync(p, "utf8")); } catch {}
}
if (!Array.isArray(doc.entries)) doc.entries = [];
const exists = doc.entries.some(
  (e) => e.path === parentDir && Array.isArray(e.include_only) && e.include_only.includes(dirName)
);
if (!exists) {
  doc.entries.push({ path: parentDir, include_only: [dirName] });
}
fs.writeFileSync(p, JSON.stringify(doc, null, 2) + "\n", "utf8");
' "${PLUGINS_JSON}" "${PLUGIN_PARENT}" "${PLUGIN_DIR_NAME}"

echo "[OK] Registered plugin in ${PLUGINS_JSON} -> ${PLUGIN_ROOT}"
echo ""
echo "=== Next Step (One-Time Chrome Extension Load) ==="
echo "1. Open chrome://extensions in Google Chrome"
echo "2. Enable 'Developer mode' (top-right)"
echo "3. Click 'Load unpacked' and select:"
echo "   ${EXTENSION_DIR}"
echo "   (Expected Extension ID: ${EXTENSION_ID})"
