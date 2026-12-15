#!/bin/bash
# Builds dist/claude-plugin/ — the Plugr connector packaged as a Claude plugin
# (for Claude Code, Cowork and the Claude directory). Same server as the .mcpb.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=dist/claude-plugin
rm -rf "$OUT"
mkdir -p "$OUT/server"
cp -R electron/mcp/plugin/. "$OUT/"
cp electron/mcp/server.cjs "$OUT/server/index.js"
VER=$(sed -n "s/^const VERSION = '\([^']*\)'.*/\1/p" electron/mcp/server.cjs)
node -e "
const f='$OUT/.claude-plugin/plugin.json',fs=require('fs');
const j=JSON.parse(fs.readFileSync(f,'utf8')); j.version='$VER';
fs.writeFileSync(f, JSON.stringify(j,null,2)+'\n');
JSON.parse(fs.readFileSync('$OUT/.mcp.json','utf8'));"
find "$OUT" -name .DS_Store -delete
echo "built $OUT (v$VER)"
