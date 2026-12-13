#!/usr/bin/env node
// Plugr — Claude connector (MCP server over stdio, zero dependencies).
//
// Claude Desktop launches this; it talks to the RUNNING Plugr app through
// the localhost bridge in electron/lib/mcpBridge.cjs. Read-only: every tool
// is annotated readOnlyHint, and the bridge has no write routes.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const VERSION = '0.1.0';
const BRIDGE = path.join(os.homedir(), 'Library', 'Application Support', 'plugr', 'claude-connector.json');

const RO = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const TOOLS = [
  {
    name: 'get_summary',
    title: 'Library summary',
    description: 'Overview of the user\'s plugin & music-app library in Plugr: item counts by format, how many are up to date / have updates / need a manual check / have no source, how many updates go through an update app (Native Access, Softube Central, …) vs a direct download, how many are paid major upgrades, last scan and last update-check time, and free disk space. Start here.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_updates',
    title: 'List available updates',
    description: 'Plugins/apps with an update available, one row per product (formats merged), with installed → latest version, whether it is a paid major upgrade, and which update app installs it (null = download from the developer). Filter by update app name (e.g. "Native Access") or developer.',
    inputSchema: { type: 'object', properties: {
      updateApp: { type: 'string', description: 'Update/companion app name, or "none" for direct downloads' },
      developer: { type: 'string' },
      includeMajor: { type: 'boolean', description: 'Include paid major upgrades (default true)' },
      includeIgnored: { type: 'boolean', description: 'Include updates the user chose to ignore (default false)' },
      limit: { type: 'integer', minimum: 1, maximum: 1000 },
    } },
  },
  {
    name: 'list_update_apps',
    title: 'List update apps',
    description: 'The vendor update apps ("companion apps") Plugr knows about for this library — Native Access, Softube Central, Plugin Alliance Installation Manager, etc. — with whether each is installed, which developers it covers, and how many products it has updates for. Use to plan an update run: run them one at a time, largest first.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_plugin',
    title: 'Plugin details',
    description: 'Everything Plugr knows about one plugin/app by name: every installed format with version, update status, path, size and macOS compatibility, its update source, its update app, and which DAW projects use it.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Plugin name, "Developer Name", or Plugr id' } }, required: ['query'] },
  },
  {
    name: 'explain_status',
    title: 'Explain update status',
    description: 'Why Plugr shows a plugin as outdated / up to date / check manually / failed / no source: the versions compared, the page checked, and where the source came from (Plugr registry vs the user).',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'find_cleanup',
    title: 'Find things to clean up',
    description: 'Disk-cleanup candidates with sizes: duplicate copies, old versions, VST2 copies of plugins the user also has as VST3, and Intel-only plugins that stop working on macOS 28. Each item says how many scanned projects use it. Nothing is deleted by this tool.',
    inputSchema: { type: 'object', properties: {
      kind: { type: 'string', enum: ['all', 'duplicates', 'old-versions', 'format-leftovers', 'intel-only'] },
      limit: { type: 'integer', minimum: 1, maximum: 2000 },
    } },
  },
  {
    name: 'project_usage',
    title: 'Projects using a plugin',
    description: 'Which of the user\'s scanned Ableton / Logic / FL Studio projects use a plugin, newest first, and in which format.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
].map((t) => ({ ...t, annotations: { title: t.title, ...RO } }));

function readBridge() {
  try { return JSON.parse(fs.readFileSync(BRIDGE, 'utf8')); } catch { return null; }
}

function callBridge(name, args) {
  return new Promise((resolve, reject) => {
    const b = readBridge();
    if (!b) return reject(new Error('Plugr is not running. Open Plugr on this Mac and try again.'));
    const q = `/tool?name=${encodeURIComponent(name)}&args=${encodeURIComponent(JSON.stringify(args || {}))}`;
    const req = http.request({ host: '127.0.0.1', port: b.port, path: q, method: 'GET',
      headers: { authorization: `Bearer ${b.token}` }, timeout: 20000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        let data; try { data = JSON.parse(body); } catch { data = { error: body }; }
        if (res.statusCode !== 200) return reject(new Error(data.error || `Plugr returned ${res.statusCode}`));
        resolve(data);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Plugr did not answer in time.')));
    req.on('error', () => reject(new Error('Plugr is not running (or was restarted). Open Plugr on this Mac and try again.')));
    req.end();
  });
}

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notification
  try {
    if (method === 'initialize') {
      return send({ jsonrpc: '2.0', id, result: {
        protocolVersion: (params && params.protocolVersion) || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'plugr', title: 'Plugr', version: VERSION },
        instructions: 'Plugr knows every plugin and music app on this Mac, which are out of date, which update app installs each update, and which DAW projects use what. All tools are read-only. Counts are per installed file (VST3/AU/AAX each count). Updates must be installed in the vendor update apps, one app at a time (macOS installs packages serially); after an update app finishes, the user should rescan in Plugr.',
      } });
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      const name = params && params.name;
      if (!TOOLS.find((t) => t.name === name)) {
        return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } });
      }
      try {
        const data = await callBridge(name, (params && params.arguments) || {});
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] } });
      } catch (e) {
        return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
      }
    }
    return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    return send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e && e.message || e) } });
  }
}

let buf = '';
let pending = 0;
let ended = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    pending++;
    handle(msg).finally(() => { pending--; if (ended && pending === 0) process.exit(0); });
  }
});
process.stdin.on('end', () => { ended = true; if (pending === 0) process.exit(0); });
