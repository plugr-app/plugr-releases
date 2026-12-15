// Actions the Claude connector can take in Plugr.
//
// Main forwards each request from the connector (electron/mcp/server.cjs →
// lib/mcpBridge.cjs) to the renderer, which runs it HERE with the same
// handlers the UI uses: the trial gates, the paid-feature gates and the
// React state all stay in one place, and whatever Claude changes shows up
// in the window immediately. Nothing here deletes or moves files.
import { isUpdateMuted, isMajorUpgrade } from '../util/format.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function label(it) {
  return it.developer && it.developer !== 'Unknown' ? `${it.developer} ${it.name}` : it.name;
}

// Resolve a name ("Serum", "Xfer Records Serum", or a Plugr id) to every
// format of ONE product. Ambiguous names come back as an error listing the
// candidates, so Claude asks or narrows rather than acting on the wrong one.
// Product identity for resolving a name: developer + name, punctuation
// stripped, so "Invisible_Limiter" (VST3) and "Invisible Limiter" (AU) and a
// plugin's standalone app all count as one product. (The library's own
// groupKeyOf keeps apps apart, which is right for display, not for names.)
const productKey = (it) => `${norm(it.developer)}|${norm(it.name)}`;

export function resolveProduct(items, query, _groupKeyOf, groupKeyOf = productKey) {
  const q = String(query || '').trim();
  if (!q) return { error: 'Give a plugin name.' };
  const expand = (hits) => {
    const keys = new Set(hits.map(groupKeyOf));
    return items.filter((it) => keys.has(groupKeyOf(it)));
  };
  const byId = items.filter((it) => it.id === q);
  if (byId.length) return { items: expand(byId) };
  const nq = norm(q);
  const tiers = [
    (it) => norm(it.name) === nq || norm(label(it)) === nq,
    (it) => norm(it.name).startsWith(nq) || norm(label(it)).startsWith(nq),
    (it) => norm(it.name).includes(nq) || norm(label(it)).includes(nq),
  ];
  for (const test of tiers) {
    const hits = items.filter(test);
    if (!hits.length) continue;
    const groups = new Map();
    for (const it of hits) if (!groups.has(groupKeyOf(it))) groups.set(groupKeyOf(it), it);
    if (groups.size === 1) return { items: expand(hits) };
    const names = [...groups.values()].slice(0, 15).map(label);
    return { error: `"${q}" matches ${groups.size} products: ${names.join('; ')}${groups.size > 15 ? '; …' : ''}. Use one of those names.` };
  }
  return { error: `Nothing in Plugr matches "${q}".` };
}

function resolveMany(ctx, queries) {
  const list = Array.isArray(queries) ? queries : (queries ? [queries] : []);
  const items = [];
  const errors = [];
  const seen = new Set();
  for (const q of list) {
    const r = resolveProduct(ctx.items, q, ctx.groupKeyOf);
    if (r.error) { errors.push(r.error); continue; }
    for (const it of r.items) if (!seen.has(it.id)) { seen.add(it.id); items.push(it); }
  }
  return { items, errors };
}

// One display name per product, even when formats spell it differently
// ("Invisible_Limiter" VST3 vs "Invisible Limiter" AU).
function productNames(items) {
  const by = new Map();
  for (const it of items) { const k = norm(label(it)); if (!by.has(k)) by.set(k, label(it)); }
  return [...by.values()];
}

function companionName(it) {
  const c = it && it.registry && it.registry.companionApp;
  return c && c.name ? c.name : null;
}

function statusRow(it, u) {
  return {
    name: label(it),
    format: it.format,
    installed: (u && u.installedVersion) || it.version || null,
    status: u ? u.status : 'not checked',
    latest: (u && u.latestVersion) || null,
    majorUpgrade: !!(u && isMajorUpgrade(it, u)),
    ignored: !!(u && isUpdateMuted(it, u)),
  };
}

// Collapse per-format rows into one line per product when every format
// says the same thing — keeps answers short for Claude and the user.
function summarizeRows(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = `${r.name}|${r.installed}|${r.status}|${r.latest}`;
    const cur = by.get(k);
    if (cur) cur.formats.push(r.format);
    else by.set(k, { ...r, formats: [r.format] });
  }
  return [...by.values()].map(({ format, ...rest }) => rest);
}

const IGNORE_PATCH = {
  'this-version': null, // filled per item with the live latest version
  'all': { ignoreAllUpdates: true },
  'major-upgrades': { ignoreMajorUpgrades: true },
  'stop': { ignoreAllUpdates: null, ignoredUpdateVersion: null, ignoreMajorUpgrades: null },
};

export async function runConnectorAction(ctx, name, args) {
  const a = args || {};
  switch (name) {
    case 'rescan_plugins': {
      let items = [];
      const errors = [];
      if (!a.updateApp && !a.plugins) return { error: 'Say which plugins (plugins) or which update app (updateApp) to rescan. For the whole library use scan_library.' };
      if (a.updateApp) {
        const want = norm(a.updateApp);
        items = ctx.items.filter((it) => companionName(it) && norm(companionName(it)) === want);
        if (!items.length) errors.push(`No plugins in Plugr are managed by "${a.updateApp}".`);
      }
      if (a.plugins) {
        const r = resolveMany(ctx, a.plugins);
        items = items.concat(r.items);
        errors.push(...r.errors);
      }
      if (!items.length) return { error: errors.join(' ') || 'Nothing to rescan.' };
      const ids = [...new Set(items.map((it) => it.id))];
      const res = await ctx.rescanAndCheck(ids, { quiet: true });
      if (!res || res.error) return { error: (res && res.error) || 'Rescan failed.' };
      const byId = new Map(ctx.items.map((it) => [it.id, it]));
      const rows = (res.results || []).map((u) => statusRow(byId.get(u.id) || {}, u));
      return {
        rescanned: ids.length,
        versionChanges: (res.changed || []).map((c) => ({ name: c.name, from: c.from, to: c.to })),
        missingFromDisk: (res.missing || []).map((m) => m.name),
        stillOutdated: summarizeRows(rows.filter((r) => r.status === 'outdated' && !r.ignored)),
        upToDate: rows.filter((r) => r.status === 'current' || r.status === 'ahead').length,
        notes: errors.length ? errors : undefined,
        hint: (res.missing || []).length ? 'Some bundles are gone from disk (renamed or uninstalled) — run scan_library to pick up new or renamed plugins.' : undefined,
      };
    }

    case 'check_updates': {
      if (!a.plugins) {
        ctx.runUpdateCheck();
        return { started: true, message: 'Checking the whole library for updates. This takes a few minutes; call get_summary afterwards (its last update check time changes when it finishes).' };
      }
      const r = resolveMany(ctx, a.plugins);
      if (!r.items.length) return { error: r.errors.join(' ') };
      const res = await ctx.checkItems(r.items);
      if (!res || res.error) return { error: (res && res.error) || 'Check failed.' };
      const byId = new Map(r.items.map((it) => [it.id, it]));
      return {
        results: summarizeRows((res.results || []).map((u) => statusRow(byId.get(u.id) || {}, u))),
        notChecked: res.blocked ? `${res.blocked} file(s) are past the trial's 100-plugin limit` : undefined,
        notes: r.errors.length ? r.errors : undefined,
      };
    }

    case 'scan_library': {
      ctx.runScan();
      return { started: true, message: 'Full library scan started. It usually takes a minute or two and finds newly installed, renamed and removed plugins. Run check_updates afterwards for fresh update status.' };
    }

    case 'ignore_update': {
      const mode = a.mode || 'this-version';
      if (!(mode in IGNORE_PATCH)) return { error: `mode must be one of: ${Object.keys(IGNORE_PATCH).join(', ')}` };
      const r = resolveMany(ctx, a.plugins);
      if (!r.items.length) return { error: r.errors.join(' ') };
      let done = 0;
      const skipped = [];
      for (const it of r.items) {
        let patch = IGNORE_PATCH[mode];
        if (mode === 'this-version') {
          const u = ctx.updates[it.id];
          if (!u || u.status !== 'outdated' || !u.latestVersion) { skipped.push(`${label(it)} (${it.format}): no update to ignore`); continue; }
          patch = { ignoredUpdateVersion: u.latestVersion };
        }
        await ctx.setItemOverride(it.id, patch);
        done++;
      }
      return { mode, changed: done, products: productNames(r.items), skipped: skipped.length ? skipped : undefined, notes: r.errors.length ? r.errors : undefined };
    }

    case 'set_plugin_info': {
      const r = resolveMany(ctx, a.plugins);
      if (!r.items.length) return { error: r.errors.join(' ') };
      const patch = {};
      if (typeof a.favorite === 'boolean') patch.favorite = a.favorite;
      if (typeof a.hidden === 'boolean') patch.hidden = a.hidden;
      if (a.category !== undefined) patch.category = a.category || null;
      if (a.subcategory !== undefined) patch.subcategory = a.subcategory || null;
      if (Array.isArray(a.tags)) patch.tags = a.tags.map(String).filter(Boolean);
      if (typeof a.notes === 'string') patch.notes = a.notes;
      if (!Object.keys(patch).length) return { error: 'Nothing to change: pass favorite, hidden, category, subcategory, tags or notes.' };
      if (!ctx.canEdit()) return { error: "Editing plugins needs a Plugr license or an active trial. The user can subscribe from Plugr's Help menu." };
      // One key per call so each paid-feature gate sees the change it guards.
      for (const it of r.items) {
        for (const [k, v] of Object.entries(patch)) await ctx.setItemOverride(it.id, { [k]: v });
      }
      return { changed: r.items.length, products: productNames(r.items), set: patch, notes: r.errors.length ? r.errors : undefined };
    }

    case 'open_update_app': {
      const want = norm(a.name);
      if (!want) return { error: 'Give the update app name, e.g. "Native Access".' };
      const hit = ctx.items.find((it) => companionName(it) && norm(companionName(it)) === want)
        || ctx.items.find((it) => companionName(it) && norm(companionName(it)).includes(want));
      if (!hit) return { error: `Plugr doesn't know an update app called "${a.name}". list_update_apps shows the ones it knows.` };
      const res = await ctx.api.openCompanionApp(hit.registry.companionApp);
      if (res && res.ok === false) return { error: res.error || `Couldn't open ${companionName(hit)}.` };
      return { opened: companionName(hit) };
    }

    case 'open_page': {
      const r = resolveProduct(ctx.items, a.plugin, ctx.groupKeyOf);
      if (r.error) return { error: r.error };
      const it = r.items[0];
      const reg = it.registry || {};
      const which = a.which || 'update';
      const url = which === 'homepage' ? reg.homepage
        : which === 'download' ? (reg.downloadUrl || reg.updateUrl)
        : (reg.updateUrl || reg.downloadUrl || reg.homepage);
      if (!url) return { error: `Plugr has no ${which} page for ${label(it)}.` };
      await ctx.api.openExternal(url);
      return { opened: url, plugin: label(it) };
    }

    case 'reveal_in_finder': {
      const r = resolveProduct(ctx.items, a.plugin, ctx.groupKeyOf);
      if (r.error) return { error: r.error };
      const pick = (a.format && r.items.find((it) => norm(it.format) === norm(a.format))) || r.items[0];
      if (!pick.path) return { error: `Plugr has no file path for ${label(pick)}.` };
      await ctx.api.openInFinder(pick.path);
      return { revealed: pick.path };
    }

    case 'show_in_plugr': {
      const r = resolveProduct(ctx.items, a.plugin, ctx.groupKeyOf);
      if (r.error) return { error: r.error };
      ctx.showItem(r.items[0]);
      return { shown: label(r.items[0]) };
    }

    default:
      return { error: `Unknown action ${name}` };
  }
}
