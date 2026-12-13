#!/bin/bash
# Builds dist/Plugr.mcpb — the one-click Claude Desktop extension for the
# Plugr connector. A .mcpb is a zip of manifest.json + the server.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=dist/claude-connector
rm -rf "$OUT" dist/Plugr.mcpb
mkdir -p "$OUT/server"
cp electron/mcp/manifest.json "$OUT/manifest.json"
cp electron/mcp/server.cjs "$OUT/server/index.js"
if [ -f build/icon.png ]; then cp build/icon.png "$OUT/icon.png"; elif [ -f build/icons/512x512.png ]; then cp build/icons/512x512.png "$OUT/icon.png"; fi
node -e "JSON.parse(require('fs').readFileSync('$OUT/manifest.json','utf8'))"
(cd "$OUT" && zip -qr ../Plugr.mcpb .)
echo "built dist/Plugr.mcpb"
