// Localhost bridge between the running Plugr app and the Claude connector
// (electron/mcp/server.cjs, which Claude Desktop launches over stdio).
//
// Why a bridge instead of letting the connector read library-cache.json:
// the cache sits in a folder other processes shouldn't poke at, can live
// in iCloud when sync is on, and is only consistent through main's write
// chain. So main serves read-only answers on 127.0.0.1 with a random
// bearer token, and writes {port, token} to a 0600 file the connector
// reads. Nothing listens on a network interface. Reads are answered here;
// changes (/action) are handed to main's runAction, which runs them in the
// renderer with the same gates as the UI. No route deletes or moves files.
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { buildIndex, TOOLS } = require('./mcpQueries.cjs');
const { getDeveloperEntry, resolveCompanionApp } = require('./registryLookup.cjs');
const companionFor = (dev) => { try { return resolveCompanionApp(getDeveloperEntry(dev)); } catch { return null; } };

const BRIDGE_FILE = 'claude-connector.json';
// Actions the connector may ask for. Nothing here deletes or moves files.
const ACTIONS = new Set([
  'rescan_plugins', 'check_updates', 'scan_library', 'ignore_update', 'set_plugin_info',
  'open_update_app', 'open_page', 'reveal_in_finder', 'show_in_plugr', 'set_project_info',
]);
let server = null;
let memo = { at: 0, idx: null };

function companionInstalled(app) {
  try {
    if (app && app.path && fs.existsSync(app.path)) return true;
    if (app && app.name && fs.existsSync(path.join('/Applications', `${app.name}.app`))) return true;
  } catch { /* fall through */ }
  return false;
}

/**
 * @param {object} opts
 * @param {string} opts.anchorDir   fixed per-user dir the connector can find (Application Support/plugr)
 * @param {() => Promise<object>} opts.loadCache
 * @param {() => Promise<object>} opts.loadProjects
 * @param {string} opts.version
 * @param {(name: string, args: object) => Promise<object>} [opts.runAction]
 * @param {() => Promise<{ok: boolean, reason?: string}>} [opts.checkAccess]
 * @param {() => ({version: number, byItem: object} | null)} [opts.getUsage]  project usage from the renderer's matcher
 */
function start({ anchorDir, loadCache, loadProjects, version, runAction, checkAccess, getUsage }) {
  if (server) return;
  const token = crypto.randomBytes(24).toString('hex');
  server = http.createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'unauthorized' });
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/ping') return send(200, { ok: true, app: 'Plugr', version });
      // Paid feature (on during the trial). The ping above stays open so
      // the connector can tell "not running" apart from "locked".
      if (typeof checkAccess === 'function') {
        const gate = await checkAccess();
        if (gate && gate.ok === false) {
          return send(402, { error: gate.reason && /trial has ended/i.test(gate.reason)
            ? "Plugr's free trial has ended, so AI apps can't use Plugr until it's subscribed. The user can subscribe from Plugr → Help → License, or at plugr.co/pricing."
            : (gate.reason || 'Using Plugr from an AI app needs a Plugr subscription.') });
        }
      }
      if (url.pathname === '/action') {
        // Changes go through the renderer (see runConnectorAction in main).
        const name = url.searchParams.get('name');
        if (!ACTIONS.has(name) || typeof runAction !== 'function') return send(404, { error: `unknown action ${name}` });
        let args = {};
        try { args = JSON.parse(url.searchParams.get('args') || '{}'); } catch { return send(400, { error: 'bad args' }); }
        const result = await runAction(name, args);
        memo = { at: 0, idx: null };   // the next read sees the change
        if (result && result.error) return send(422, { error: result.error });
        return send(200, result || { ok: true });
      }
      if (url.pathname !== '/tool') return send(404, { error: 'not found' });
      const name = url.searchParams.get('name');
      const fn = TOOLS[name];
      if (!fn) return send(404, { error: `unknown tool ${name}` });
      let args = {};
      try { args = JSON.parse(url.searchParams.get('args') || '{}'); } catch { return send(400, { error: 'bad args' }); }
      // Rebuild at most every few seconds — a burst of tool calls in one
      // Claude turn shouldn't re-parse a 10 MB cache each time.
      // Held locally: an action finishing mid-request resets `memo`.
      const usage = typeof getUsage === 'function' ? getUsage() : null;
      const usageVersion = usage ? usage.version : 0;
      let idx = memo.idx;
      if (!idx || Date.now() - memo.at > 5000 || memo.usageVersion !== usageVersion) {
        const [cache, projects] = await Promise.all([loadCache(), loadProjects().catch(() => null)]);
        idx = buildIndex(cache || {}, projects || {}, { companionFor, usage });
        memo = { at: Date.now(), idx, usageVersion };
      }
      let diskFreeBytes;
      try { const s = await fs.promises.statfs('/'); diskFreeBytes = s.bavail * s.bsize; } catch { /* older node */ }
      const result = fn(idx, { ...args, diskFreeBytes, isInstalled: companionInstalled });
      return send(200, result);
    } catch (err) {
      return send(500, { error: String(err && err.message || err) });
    }
  });
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    try {
      fs.mkdirSync(anchorDir, { recursive: true });
      const file = path.join(anchorDir, BRIDGE_FILE);
      fs.writeFileSync(file, JSON.stringify({ port, token, pid: process.pid, version }), { mode: 0o600 });
      fs.chmodSync(file, 0o600);
    } catch (e) { console.warn('[claude-connector] could not write bridge file', e); }
  });
  server.on('error', (e) => console.warn('[claude-connector] bridge error', e));
}

function stop(anchorDir) {
  try { if (server) server.close(); } catch { /* ignore */ }
  server = null;
  // Only remove the file this process wrote: another Plugr may own it now.
  try {
    const file = path.join(anchorDir, BRIDGE_FILE);
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cur && cur.pid === process.pid) fs.unlinkSync(file);
  } catch { /* ignore */ }
}

module.exports = { start, stop, BRIDGE_FILE };
