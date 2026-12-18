#!/usr/bin/env node
// Plugr — Claude connector (MCP server over stdio, zero dependencies).
//
// Claude Desktop launches this; it talks to the RUNNING Plugr app through
// the localhost bridge in electron/lib/mcpBridge.cjs. Read tools are
// annotated readOnlyHint; action tools change Plugr's own data or open
// things, and none deletes or moves a file.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const VERSION = '0.4.0';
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
    description: 'Plugins/apps with an update available, one row per product (formats merged, suites like Neutron 5 or RX 11 collapsed to one row), free updates first, then paid major upgrades. Each row: installed → latest, which update app installs it, or the download page when there is none. Filter by update app name (e.g. "Native Access", or "none" for direct downloads), developer, or kind (plugins / apps).',
    inputSchema: { type: 'object', properties: {
      updateApp: { type: 'string', description: 'Update/companion app name, or "none" for direct downloads' },
      kind: { type: 'string', enum: ['all', 'plugins', 'apps'] },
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
    description: 'Everything Plugr knows about one plugin by name: tags, favorite, notes, every installed format with version, update status, path, size and macOS compatibility, its update source and download page, its update app, and how many projects use it. If the name isn\'t installed it says so and suggests the closest matches (e.g. an older or newer version).',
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
    description: 'Which of the user\'s scanned Ableton / Logic / FL Studio projects use one plugin: count, first and last use, projects per year, and the newest projects (limit, default 20). For rankings across the library use list_plugins or usage_by_type instead.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 1000 } }, required: ['query'] },
  },
  {
    name: 'list_plugins',
    title: 'List and rank plugins',
    description: 'The whole library as products (all formats of a plugin merged), filtered and ranked. Use this for "what do I use most", "which synths have I never used", "everything tagged X", "my favorites". Each row has category, subcategory, formats, tags, favorite, how many scanned projects use it and when it was last used. Filters: category (Instrument, Effect, MIDI, Application), subcategory (Synth, Sampler, Drums, EQ, Dynamics, Reverb, Delay, Modulation, Distortion, Pitch, Imaging, Utility, Creative, Multi-Effect…), developer, tag, favorite, format, search, usage ("used" or "unused"), since (ISO date: count only projects modified after it, for recent habits), uncategorized (true: only plugins with no category or no subcategory, the ones to categorize with set_plugin_info). sortBy: projects (default), recent, name, size.',
    inputSchema: { type: 'object', properties: {
      category: { type: 'string' }, subcategory: { type: 'string' }, developer: { type: 'string' }, tag: { type: 'string' },
      favorite: { type: 'boolean' }, format: { type: 'string' }, search: { type: 'string' },
      usage: { type: 'string', enum: ['used', 'unused'] }, since: { type: 'string', description: 'ISO date, e.g. 2025-01-01' },
      sortBy: { type: 'string', enum: ['projects', 'recent', 'name', 'size'] }, limit: { type: 'integer', minimum: 1, maximum: 1000 },
      includeHidden: { type: 'boolean' }, uncategorized: { type: 'boolean' },
    } },
  },
  {
    name: 'usage_by_type',
    title: 'Usage by plugin type',
    description: 'How the user\'s projects break down by plugin type (or by developer): for each group, how many plugins they own, how many they actually use, how many projects use any of them, and the most-used ones. Answers "what kinds of plugins do I reach for, and which do I rarely use" in one call. groupBy: subcategory (default), category, developer. since: ISO date to look only at recent projects.',
    inputSchema: { type: 'object', properties: {
      groupBy: { type: 'string', enum: ['subcategory', 'category', 'developer'] }, since: { type: 'string' }, top: { type: 'integer', minimum: 1, maximum: 20 },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Groups to return in full (default 25); the rest are listed by name' },
    } },
  },
  {
    name: 'list_projects',
    title: 'List projects',
    description: 'The user\'s scanned DAW projects (Ableton, Logic, FL Studio) with id, name, DAW, last modified, folder, status, tags, rating, tempo, key, plugin count and how many plugins it uses that aren\'t installed. Filters: search (name), folder (part of the path), plugin (projects using it), tag, untagged, status (a status name, or "none"), daw, since/before (ISO dates), key, tempoMin/tempoMax, missingPlugins. sortBy: modified (default), name, plugins. Use the ids with set_project_info.',
    inputSchema: { type: 'object', properties: {
      search: { type: 'string' }, folder: { type: 'string' }, plugin: { type: 'string' }, tag: { type: 'string' }, untagged: { type: 'boolean' },
      status: { type: 'string' }, daw: { type: 'string', enum: ['ableton', 'logic', 'flstudio'] }, since: { type: 'string' }, before: { type: 'string' },
      key: { type: 'string', description: 'Root key, e.g. "G", "F#", "Bb" (major/minor isn\'t stored)' },
      tempoMin: { type: 'number' }, tempoMax: { type: 'number' },
      missingPlugins: { type: 'boolean', description: 'Only projects that use a plugin that isn\'t installed' },
      sortBy: { type: 'string', enum: ['modified', 'name', 'plugins'] }, limit: { type: 'integer', minimum: 1, maximum: 1000 },
    } },
  },
  {
    name: 'get_project',
    title: 'Project details',
    description: 'One project by id or name: path, DAW version, status, tags, rating, notes, tempo, key, the plugins it uses, plugins it uses that aren\'t installed, and older versions it loads where a newer one is installed.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'missing_plugins',
    title: 'Plugins projects need',
    description: 'Plugins the user\'s projects use that aren\'t installed, and older versions projects still load where a newer one is installed (e.g. Neutron 3 when Neutron 5 is installed), with how many projects use each and when last. kind: all (default), not-installed, older-versions. since: ISO date to only count recent projects.',
    inputSchema: { type: 'object', properties: {
      kind: { type: 'string', enum: ['all', 'not-installed', 'older-versions'] }, since: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 1000 },
    } },
  },
].map((t) => ({ ...t, annotations: { title: t.title, ...RO } }));

// Actions — they change Plugr's own data (update status, ignore flags,
// favorites, tags…) or open an app/page/Finder window. None deletes or
// moves a file, so none is destructive.
const ACT = (extra) => ({ readOnlyHint: false, destructiveHint: false, openWorldHint: false, ...extra });
const PLUGINS = { type: 'array', items: { type: 'string' }, description: 'Plugin names ("Serum", or "Xfer Records Serum" when a name is ambiguous). Each name covers every installed format of that plugin.' };
const ACTIONS = [
  {
    name: 'rescan_plugins',
    title: 'Rescan plugins',
    description: 'Re-read the installed version of some plugins from disk and re-check their updates — use right after the user (or an update app) installed updates. Give plugin names, or an update app name to rescan everything it manages (e.g. "Native Access" after it finished). Returns version changes and what is still outdated. Does not find newly installed plugins; use scan_library for that.',
    inputSchema: { type: 'object', properties: { plugins: PLUGINS, updateApp: { type: 'string', description: 'Update app name, e.g. "Native Access", "Softube Central"' } } },
    annotations: ACT({ idempotentHint: true, openWorldHint: true }),
  },
  {
    name: 'check_updates',
    title: 'Check for updates',
    description: 'Check developers\' sites for newer versions. With plugin names, checks just those and returns the results. Without, starts a check of the whole library (a few minutes) and returns immediately.',
    inputSchema: { type: 'object', properties: { plugins: PLUGINS } },
    annotations: ACT({ idempotentHint: true, openWorldHint: true }),
  },
  {
    name: 'scan_library',
    title: 'Scan the library',
    description: 'Full scan of every plugin folder and /Applications: finds newly installed, renamed and removed plugins. Starts it and returns immediately; takes a minute or two.',
    inputSchema: { type: 'object', properties: {} },
    annotations: ACT({ idempotentHint: true }),
  },
  {
    name: 'ignore_update',
    title: 'Ignore an update',
    description: 'Silence an update in Plugr. mode "this-version" ignores the current latest version only (comes back when a newer one ships), "major-upgrades" ignores paid major upgrades but keeps free updates within the installed major, "all" ignores every update for the plugin, "stop" un-ignores. Ask the user before ignoring on their behalf.',
    inputSchema: { type: 'object', properties: { plugins: PLUGINS, mode: { type: 'string', enum: ['this-version', 'major-upgrades', 'all', 'stop'] } }, required: ['plugins'] },
    annotations: ACT({ idempotentHint: true }),
  },
  {
    name: 'set_plugin_info',
    title: 'Edit plugin info',
    description: 'Set favorite, hidden, category/subcategory, tags or notes on plugins in Plugr. Use addTags/removeTags to change tags without losing existing ones. Only Plugr\'s own records change; the plugin files are untouched.',
    inputSchema: { type: 'object', properties: {
      plugins: PLUGINS,
      favorite: { type: 'boolean' },
      hidden: { type: 'boolean' },
      category: { type: 'string', description: 'Instrument, Effect, MIDI or Application. Other values are refused.' },
      subcategory: { type: 'string', description: 'Instrument: Synth, Sampler, Drums, Keys, Bass, Guitar, Orchestral, Generator. Effect: EQ, Dynamics, Reverb, Delay, Modulation, Distortion, Pitch, Imaging, Utility, Creative, Multi-Effect. Application: DAW, Application. MIDI has none. Other values are refused.' },
      addTags: { type: 'array', items: { type: 'string' }, description: 'Tags to add, keeping existing ones' },
      removeTags: { type: 'array', items: { type: 'string' } },
      tags: { type: 'array', items: { type: 'string' }, description: 'Replaces ALL of the plugin\'s tags. Prefer addTags.' },
      notes: { type: 'string' },
    }, required: ['plugins'] },
    annotations: ACT({ idempotentHint: true }),
  },
  {
    name: 'set_project_info',
    title: 'Organize projects',
    description: 'Tag, set the status, rating (A–F) or notes of DAW projects in Plugr. Pass project ids from list_projects (or exact names; a name shared by several saved files is refused unless allMatching is true). Only Plugr\'s records change; project files are untouched. Statuses are the user\'s own list (list_projects returns it).',
    inputSchema: { type: 'object', properties: {
      projects: { type: 'array', items: { type: 'string' }, description: 'Project ids or exact names' },
      allMatching: { type: 'boolean' },
      addTags: { type: 'array', items: { type: 'string' } },
      removeTags: { type: 'array', items: { type: 'string' } },
      tags: { type: 'array', items: { type: 'string' }, description: 'Replaces all tags. Prefer addTags.' },
      status: { type: ['string', 'null'] },
      rating: { type: ['string', 'null'], description: 'A, B, C, D or F; null clears' },
      notes: { type: 'string' },
    }, required: ['projects'] },
    annotations: ACT({ idempotentHint: true }),
  },
  {
    name: 'open_update_app',
    title: 'Open an update app',
    description: 'Open a vendor update app (Native Access, Softube Central, Arturia Software Center, …) on this Mac so its updates can be installed.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    annotations: ACT({}),
  },
  {
    name: 'open_page',
    title: 'Open a plugin page',
    description: 'Open a plugin\'s update/release-notes page, download page or developer homepage in the user\'s browser.',
    inputSchema: { type: 'object', properties: { plugin: { type: 'string' }, which: { type: 'string', enum: ['update', 'download', 'homepage'] } }, required: ['plugin'] },
    annotations: ACT({ openWorldHint: true }),
  },
  {
    name: 'reveal_in_finder',
    title: 'Show in Finder',
    description: 'Reveal a plugin\'s file in Finder (optionally a specific format: VST3, AU, AAX, CLAP, VST2, App).',
    inputSchema: { type: 'object', properties: { plugin: { type: 'string' }, format: { type: 'string' } }, required: ['plugin'] },
    annotations: ACT({}),
  },
  {
    name: 'show_in_plugr',
    title: 'Show in Plugr',
    description: 'Bring Plugr to the front with a plugin selected, so the user sees its details.',
    inputSchema: { type: 'object', properties: { plugin: { type: 'string' } }, required: ['plugin'] },
    annotations: ACT({ idempotentHint: true }),
  },
].map((t) => ({ ...t, annotations: { title: t.title, ...t.annotations } }));
const ACTION_NAMES = new Set(ACTIONS.map((t) => t.name));
const ALL_TOOLS = [...TOOLS, ...ACTIONS];

function readBridge() {
  try { return JSON.parse(fs.readFileSync(BRIDGE, 'utf8')); } catch { return null; }
}

function callBridge(name, args, route = 'tool') {
  return new Promise((resolve, reject) => {
    const b = readBridge();
    if (!b) return reject(new Error('Plugr is not running. Open Plugr on this Mac and try again.'));
    const q = `/${route}?name=${encodeURIComponent(name)}&args=${encodeURIComponent(JSON.stringify(args || {}))}`;
    const req = http.request({ host: '127.0.0.1', port: b.port, path: q, method: 'GET',
      headers: { authorization: `Bearer ${b.token}` }, timeout: route === 'action' ? 120000 : 20000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        let data; try { data = JSON.parse(body); } catch { data = { error: body }; }
        if (res.statusCode === 404 && route === 'action') return reject(new Error('This version of Plugr can\'t do that yet. Update Plugr (Help → Check for Updates) and try again.'));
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
        instructions: 'Plugr knows every plugin and music app on this Mac, which are out of date, which update app installs each update, and which DAW projects use what. Read tools never change anything. Action tools change only Plugr\'s own records (update status, ignore flags, favorites, tags, notes, project tags/status/rating) or open an app, page or Finder window; none deletes, moves or installs a file. get_summary counts installed files (VST3/AU/AAX each count); list_plugins and usage_by_type count products. For questions across the whole library (rankings, types, unused plugins) use list_plugins / usage_by_type rather than looking plugins up one by one. Project usage covers third-party plugins only, not DAW built-in devices. Updates are installed in the vendor update apps, one app at a time (macOS installs packages serially): open_update_app, let the user install, then rescan_plugins with that updateApp to confirm. Ask before ignoring updates or hiding plugins on the user\'s behalf.',
      } });
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: ALL_TOOLS } });
    if (method === 'tools/call') {
      const name = params && params.name;
      if (!ALL_TOOLS.find((t) => t.name === name)) {
        return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } });
      }
      try {
        const data = await callBridge(name, (params && params.arguments) || {}, ACTION_NAMES.has(name) ? 'action' : 'tool');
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
