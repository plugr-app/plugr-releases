// Actions the Claude connector can take in Plugr.
//
// Main forwards each request from the connector (electron/mcp/server.cjs →
// lib/mcpBridge.cjs) to the renderer, which runs it HERE with the same
// handlers the UI uses: the trial gates, the paid-feature gates and the
// React state all stay in one place, and whatever Claude changes shows up
// in the window immediately. Nothing here deletes or moves files.
import { isUpdateMuted, isMajorUpgrade } from '../util/format.js';
import { canonicalCategory, canonicalSubcategory, taxonomyText } from '../util/taxonomy.js';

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
    if (groups.size === 1) {
      // A suite name ("RX 11", "Neutron 5", "Ozone 12") covers its modules
      // too ("RX 11 De-click"): the user means the whole suite.
      const one = [...groups.values()][0];
      const prefix = norm(one.name);
      const suite = /\d$/.test(String(one.name).trim())
        ? items.filter((it) => norm(it.developer) === norm(one.developer) && norm(it.name).startsWith(prefix) && norm(it.name) !== prefix
          && new RegExp(`^${String(one.name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s`, 'i').test(String(it.name)))
        : [];
      return { items: expand(hits.concat(suite)), suiteModules: suite.length ? new Set(suite.map(groupKeyOf)).size : 0 };
    }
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
    if (r.suiteModules) errors.push(`"${q}" also covers the ${r.suiteModules} other plugins in that suite.`);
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

function shortList(list, n = 10) {
  return list.length > n ? [...list.slice(0, n), `…and ${list.length - n} more`] : list;
}

function cleanTags(list) {
  return (Array.isArray(list) ? list : (list ? [list] : [])).map((t) => String(t).trim()).filter(Boolean);
}

// Projects by id (from list_projects) or exact name. Several saved files
// often share a song's name, so a name that matches more than one is an
// error listing them, unless allMatching is set.
function resolveProjects(ctx, queries, allMatching) {
  const list = Array.isArray(queries) ? queries : (queries ? [queries] : []);
  if (!list.length) return { error: 'Say which projects: ids from list_projects, or names.' };
  const all = ctx.projects || [];
  const out = new Map();
  for (const q of list) {
    const s = String(q || '').trim();
    let hits = all.filter((p) => p.id === s);
    if (!hits.length) hits = all.filter((p) => norm(p.name) === norm(s));
    if (!hits.length) return { error: `No scanned project matches "${s}". Use list_projects to find it.` };
    if (hits.length > 1 && !allMatching) {
      return {
        error: `"${s}" matches ${hits.length} projects. Pass their ids, or allMatching: true to change all of them.`,
        candidates: hits.slice(0, 20).map((p) => ({ id: p.id, modified: p.lastModified, folder: p.path ? p.path.split('/').slice(-3, -1).join('/') : null })),
      };
    }
    for (const p of hits) out.set(p.id, p);
  }
  return { projects: [...out.values()] };
}

// Same name the read tools show (mcpQueries: displayName first), so a name
// copied from list_updates always resolves here.
function companionName(it) {
  const c = it && it.registry && it.registry.companionApp;
  return c ? (c.displayName || c.name || null) : null;
}
function companionNames(it) {
  const c = it && it.registry && it.registry.companionApp;
  return c ? [c.displayName, c.name].filter(Boolean) : [];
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

// Suites ship one plugin per module at one version (Neutron 5, RX 11):
// one row per suite instead of fifteen.
function collapseSuites(rows) {
  const groups = new Map();
  const out = [];
  for (const r of rows) {
    const m = String(r.name || '').match(/^(.+?\s\d+)(?:\s+.+)?$/);
    const k = m ? `${m[1]}|${r.installed}|${r.latest}` : null;
    if (!k) { out.push({ row: r }); continue; }
    if (!groups.has(k)) { const g = { row: r, base: m[1], n: 0 }; groups.set(k, g); out.push(g); }
    groups.get(k).n++;
  }
  return out.map((g) => (g.n > 1 ? { ...g.row, name: `${g.base} (${g.n} plugins in the suite)` } : g.row));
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
        items = ctx.items.filter((it) => companionNames(it).some((n) => norm(n) === want));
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
        freeUpdatesStillPending: collapseSuites(summarizeRows(rows.filter((r) => r.status === 'outdated' && !r.ignored && !r.majorUpgrade))),
        paidMajorUpgradesAvailable: collapseSuites(summarizeRows(rows.filter((r) => r.status === 'outdated' && !r.ignored && r.majorUpgrade)))
          .map((r) => `${r.name} ${r.installed} → ${r.latest}`),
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
      const entries = [];
      const skipped = [];
      for (const it of r.items) {
        let patch = IGNORE_PATCH[mode];
        if (mode === 'this-version') {
          const u = ctx.updates[it.id];
          if (!u || u.status !== 'outdated' || !u.latestVersion) { skipped.push(`${label(it)} (${it.format})`); continue; }
          patch = { ignoredUpdateVersion: u.latestVersion };
        }
        entries.push({ id: it.id, patch });
      }
      await ctx.setItemOverridesMany(entries);
      return { mode, changed: entries.length, products: shortList(productNames(r.items)),
        noUpdateToIgnore: skipped.length ? shortList(skipped) : undefined, notes: r.errors.length ? r.errors : undefined };
    }

    case 'set_plugin_info': {
      const r = resolveMany(ctx, a.plugins);
      if (!r.items.length) return { error: r.errors.join(' ') };
      const patch = {};
      if (typeof a.favorite === 'boolean') patch.favorite = a.favorite;
      if (typeof a.hidden === 'boolean') patch.hidden = a.hidden;
      // Categories must come from Plugr's list, the same rule the Categorize
      // window enforces; anything else would create a sidebar group of one.
      if (a.category !== undefined) {
        if (!a.category) patch.category = null;
        else {
          const cat = canonicalCategory(a.category);
          if (!cat) return { error: `"${a.category}" isn't a Plugr category. Use one of: ${taxonomyText()}.` };
          patch.category = cat;
          if (cat === 'MIDI') patch.subcategory = null;
        }
      }
      if (a.subcategory !== undefined && patch.category !== 'MIDI') {
        if (!a.subcategory) patch.subcategory = null;
        else {
          const sub = canonicalSubcategory(a.subcategory, patch.category || null);
          if (!sub) return { error: `"${a.subcategory}" isn't a valid subcategory${patch.category ? ` for ${patch.category}` : ''}. Use one of: ${taxonomyText()}.` };
          patch.subcategory = sub;
        }
      }
      if (Array.isArray(a.tags)) patch.tags = cleanTags(a.tags);
      if (typeof a.notes === 'string') patch.notes = a.notes;
      const add = cleanTags(a.addTags), remove = new Set(cleanTags(a.removeTags).map(norm));
      if (!Object.keys(patch).length && !add.length && !remove.size) return { error: 'Nothing to change: pass favorite, hidden, category, subcategory, addTags, removeTags, tags (replaces all) or notes.' };
      if (!ctx.canEdit()) return { error: "Editing plugins needs a Plugr license or an active trial. The user can subscribe from Plugr's Help menu." };
      const tagsAfter = {};
      const entries = [];
      for (const it of r.items) {
        const p2 = { ...patch };
        if (add.length || remove.size) {
          const base = patch.tags || (Array.isArray(it.tags) ? it.tags : []);
          const next = [...base.filter((t) => !remove.has(norm(t)))];
          for (const t of add) if (!next.some((x) => norm(x) === norm(t))) next.push(t);
          p2.tags = next;
          tagsAfter[label(it)] = next;
        }
        entries.push({ id: it.id, patch: p2 });
      }
      // The paid-feature gate for the most specific thing being changed.
      const gate = 'favorite' in patch ? 'pluginFavorite' : 'hidden' in patch ? 'pluginHiddenToggle'
        : ('category' in patch || 'subcategory' in patch) ? 'pluginCategoryEdit' : ('tags' in patch || add.length || remove.size) ? 'pluginTags' : 'pluginNotes';
      const ok = await ctx.setItemOverridesMany(entries, gate, 'Editing plugins');
      if (ok === false) return { error: "Editing plugins needs a Plugr license or an active trial. The user can subscribe from Plugr's Help menu." };
      const tagsNow = Object.keys(tagsAfter).length ? Object.fromEntries(Object.entries(tagsAfter).slice(0, 10)) : undefined;
      return { changed: r.items.length, products: shortList(productNames(r.items)), set: patch, tagsNow, notes: r.errors.length ? r.errors : undefined };
    }

    case 'set_project_info': {
      const r = resolveProjects(ctx, a.projects, !!a.allMatching);
      if (r.error) return { error: r.error, candidates: r.candidates };
      if (!ctx.canEditProjects()) return { error: "Organizing projects needs a Plugr license or an active trial. The user can subscribe from Plugr's Help menu." };
      let statusId;
      if (a.status !== undefined) {
        if (!a.status) statusId = null;
        else {
          const st = ctx.statusList.find((x) => norm(x.id) === norm(a.status) || norm(x.label) === norm(a.status));
          if (!st) return { error: `Unknown status "${a.status}". This library's statuses are: ${ctx.statusList.map((x) => x.label).join(', ')}.` };
          statusId = st.id;
        }
      }
      if (a.rating !== undefined && a.rating !== null && !/^[ABCDF]$/i.test(String(a.rating))) return { error: 'rating is A, B, C, D or F (or null to clear).' };
      const add = cleanTags(a.addTags), remove = new Set(cleanTags(a.removeTags).map(norm));
      const replace = Array.isArray(a.tags) ? cleanTags(a.tags) : null;
      if (statusId === undefined && a.rating === undefined && typeof a.notes !== 'string' && !replace && !add.length && !remove.size) {
        return { error: 'Nothing to change: pass addTags, removeTags, tags (replaces all), status, rating or notes.' };
      }
      for (const p of r.projects) {
        if (replace || add.length || remove.size) {
          const base = replace || ctx.projectTags[p.id] || [];
          const next = base.filter((t) => !remove.has(norm(t)));
          for (const t of add) if (!next.some((x) => norm(x) === norm(t))) next.push(t);
          await ctx.updateProjectTags(p.id, next);
        }
        if (statusId !== undefined) await ctx.updateProjectStatus(p.id, statusId);
        if (a.rating !== undefined) await ctx.updateProjectRating(p.id, a.rating ? String(a.rating).toUpperCase() : null);
        if (typeof a.notes === 'string') await ctx.updateProjectNotes(p.id, a.notes);
      }
      return { changed: r.projects.length, projects: r.projects.slice(0, 25).map((p) => p.name), truncated: r.projects.length > 25 || undefined };
    }

    case 'open_update_app': {
      const want = norm(a.name);
      if (!want) return { error: 'Give the update app name, e.g. "Native Access".' };
      const hit = ctx.items.find((it) => companionNames(it).some((n) => norm(n) === want))
        || ctx.items.find((it) => companionNames(it).some((n) => norm(n).includes(want)));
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
