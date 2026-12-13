// Read-only queries behind the Claude connector (electron/mcp/).
//
// Everything here is a pure function of the cache + project store, so it
// can be unit-tested against a copied library-cache.json and run in main
// without touching the renderer. It deliberately mirrors the renderer's
// update semantics (App.jsx updateBucketOf, util/format.js isUpdateMuted)
// rather than importing them — those are ESM in the Vite bundle.
'use strict';

function majorOf(v) {
  if (!v) return null;
  const m = String(v).match(/^\s*v?(\d+)\b/i);
  return m ? parseInt(m[1], 10) : null;
}
function isMajorUpgrade(item, u) {
  const a = majorOf(item && item.version), b = majorOf(u && u.latestVersion);
  return a != null && b != null && b >= a + 1;
}
function isMuted(item, u) {
  if (!item || !u) return false;
  if (item.ignoreAllUpdates) return true;
  if (item.ignoredUpdateVersion && item.ignoredUpdateVersion === u.latestVersion) return true;
  if (item.ignoreMajorUpgrades && isMajorUpgrade(item, u)) return true;
  return false;
}
function bucketOf(item, u) {
  const s = u && u.status;
  if (!s) return 'nosource';
  if (s === 'not-applicable') return null;
  if (s === 'outdated') return isMuted(item, u) ? 'ignored' : 'outdated';
  if (s === 'current' || s === 'ahead') return 'current';
  if (s === 'parse-failed' || s === 'error') return 'failed';
  const reg = item.registry || {};
  if (u.updateUrl || reg.updateUrl || item.sparkleFeedUrl) return 'manual';
  return 'nosource';
}
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const familyKey = (it) => {
  const d = String(it.developer || '').toLowerCase().trim();
  const n = norm(it.name);
  return d && d !== 'unknown' && n ? `${d}|${n}` : null;
};
const companionName = (it) => {
  const c = it.registry && it.registry.companionApp;
  return c ? (c.displayName || c.name || null) : null;
};

/** Merge overrides + user sources into items, the parts the connector needs. */
function buildIndex(cache, projectStore, { companionFor } = {}) {
  const lib = (cache && cache.library && cache.library.items) || [];
  const updates = (cache && cache.updates) || {};
  const ov = (cache && cache.userOverrides) || {};
  const adds = (cache && cache.userRegistryAdditions) || {};
  const items = lib.map((raw) => {
    const o = ov[raw.id] || {};
    const it = { ...raw };
    for (const k of ['hidden', 'favorite', 'ignoreAllUpdates', 'ignoredUpdateVersion', 'ignoreMajorUpgrades', 'notes', 'tags']) {
      if (o[k] != null) it[k] = o[k];
    }
    if (o.developer) it.developer = o.developer;
    if (o.category) { it.category = o.category; it.subcategory = o.subcategory || null; }
    // Re-resolve the update app against the CURRENT registry: the cached
    // one is from scan time (e.g. iZotope Portal → Native Access moved).
    if (companionFor && !o.companionApp && !(cache.userDeveloperCompanions || {})[it.developer]) {
      const c = companionFor(it.developer);
      if (c) it.registry = { ...(it.registry || {}), companionApp: c };
    }
    if (/-setapp$/i.test(String(it.identifier || ''))) {
      it.registry = { ...(it.registry || {}), companionApp: { name: 'Setapp', bundleId: 'com.setapp.DesktopClient', path: '/Applications/Setapp.app' } };
    }
    if (o.companionApp) it.registry = { ...(it.registry || {}), companionApp: o.companionApp };
    const add = adds[it.identifier || it.id];
    if (add) { it.registry = { ...(it.registry || {}), ...add }; it.sourceAddedByUser = true; }
    const u = updates[it.id] || null;
    // Same staleness rule as the renderer: a result computed against a
    // different installed version no longer describes this bundle.
    const fresh = u && (!u.installedVersion || u.installedVersion === it.version) ? u : null;
    it._update = fresh;
    it._bucket = bucketOf(it, fresh);
    it._hidden = !!(it.hidden || it.notCheckable);
    return it;
  });

  // Project usage, matched the cheap way: plugin name per project.
  const projects = (projectStore && projectStore.projectLibrary && projectStore.projectLibrary.projects) || [];
  const usage = new Map(); // normName -> [{project, format, daw, lastModified}]
  for (const p of projects) {
    for (const pl of p.plugins || []) {
      const k = norm(pl.name);
      if (!k) continue;
      if (!usage.has(k)) usage.set(k, []);
      usage.get(k).push({ project: p.name, path: p.path, daw: p.dawType, format: pl.format || null, lastModified: p.lastModified || null });
    }
  }
  return { items, projects, usage, scannedAt: cache && cache.library && cache.library.scannedAt, checkedAt: cache && cache.updatesCheckedAt };
}

function slim(it) {
  const u = it._update || {};
  return {
    id: it.id,
    name: it.name,
    developer: it.developer || null,
    format: it.format,
    installedVersion: it.version || null,
    latestVersion: u.latestVersion || null,
    status: it._bucket,
    majorUpgrade: it._bucket === 'outdated' ? isMajorUpgrade(it, u) : undefined,
    updateApp: companionName(it),
  };
}

function findItems(idx, query) {
  if (!query) return [];
  const q = String(query);
  const byId = idx.items.filter((i) => i.id === q);
  if (byId.length) return byId;
  const nq = norm(q);
  const exact = idx.items.filter((i) => norm(i.name) === nq || norm(`${i.developer} ${i.name}`) === nq);
  if (exact.length) return exact;
  return idx.items.filter((i) => norm(i.name).includes(nq)).slice(0, 25);
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

function getSummary(idx, { diskFreeBytes } = {}) {
  const vis = idx.items.filter((i) => !i._hidden);
  const counts = {};
  for (const i of vis) { const b = i._bucket || 'not-applicable'; counts[b] = (counts[b] || 0) + 1; }
  const byFormat = {};
  for (const i of vis) byFormat[i.format] = (byFormat[i.format] || 0) + 1;
  const outdated = vis.filter((i) => i._bucket === 'outdated');
  const viaApp = outdated.filter((i) => companionName(i)).length;
  return {
    items: vis.length,
    hiddenItems: idx.items.length - vis.length,
    totalSizeGB: Math.round(vis.reduce((a, i) => a + (i.sizeBytes || 0), 0) / 1e8) / 10,
    byFormat,
    updateStatus: counts,
    outdated: { total: outdated.length, handledByAnUpdateApp: viaApp, directDownload: outdated.length - viaApp,
      paidMajorUpgrades: outdated.filter((i) => isMajorUpgrade(i, i._update)).length },
    projectsScanned: idx.projects.length,
    lastScan: idx.scannedAt || null,
    lastUpdateCheck: idx.checkedAt || null,
    diskFreeGB: diskFreeBytes != null ? Math.round(diskFreeBytes / 1e8) / 10 : undefined,
    note: 'Counts are per installed file: one plugin in VST3 + AU + AAX counts three times. Run rescan/check in Plugr if lastScan is older than the user\'s last install.',
  };
}

function listUpdates(idx, { updateApp, developer, includeMajor = true, includeIgnored = false, limit = 200 } = {}) {
  let rows = idx.items.filter((i) => !i._hidden && (i._bucket === 'outdated' || (includeIgnored && i._bucket === 'ignored')));
  if (updateApp) rows = rows.filter((i) => norm(companionName(i) || 'none') === norm(updateApp));
  if (developer) rows = rows.filter((i) => norm(i.developer) === norm(developer));
  if (!includeMajor) rows = rows.filter((i) => !isMajorUpgrade(i, i._update));
  // Collapse formats: one row per product.
  const groups = new Map();
  for (const i of rows) {
    const k = familyKey(i) || i.id;
    if (!groups.has(k)) groups.set(k, { ...slim(i), formats: [], ids: [] });
    const g = groups.get(k);
    g.formats.push(i.format); g.ids.push(i.id);
  }
  const out = [...groups.values()].sort((a, b) =>
    String(a.updateApp || '~').localeCompare(String(b.updateApp || '~')) || String(a.developer).localeCompare(String(b.developer)) || a.name.localeCompare(b.name));
  return { products: out.length, files: rows.length, truncated: out.length > limit, updates: out.slice(0, limit) };
}

function listUpdateApps(idx, { isInstalled } = {}) {
  const apps = new Map();
  for (const i of idx.items) {
    if (i._hidden) continue;
    const c = i.registry && i.registry.companionApp;
    if (!c) continue;
    const name = c.displayName || c.name;
    if (!apps.has(name)) apps.set(name, { name, bundleId: c.bundleId || null, developers: new Set(), files: 0, outdatedFiles: 0, outdatedProducts: new Set() });
    const a = apps.get(name);
    a.files++; a.developers.add(i.developer);
    if (i._bucket === 'outdated') { a.outdatedFiles++; a.outdatedProducts.add(familyKey(i) || i.id); }
  }
  return [...apps.values()].map((a) => ({
    name: a.name,
    bundleId: a.bundleId,
    installed: isInstalled ? isInstalled(a) : undefined,
    developers: [...a.developers].filter(Boolean).sort(),
    managedFiles: a.files,
    outdatedFiles: a.outdatedFiles,
    outdatedProducts: a.outdatedProducts.size,
  })).sort((x, y) => y.outdatedProducts - x.outdatedProducts || x.name.localeCompare(y.name));
}

function projectUsageFor(idx, it) {
  return idx.usage.get(norm(it.name)) || [];
}

function getPlugin(idx, { query }) {
  const hits = findItems(idx, query);
  if (!hits.length) return { found: 0 };
  // Group all formats of the first product found.
  const key = familyKey(hits[0]);
  const fam = key ? idx.items.filter((i) => familyKey(i) === key) : [hits[0]];
  const first = fam[0];
  const use = projectUsageFor(idx, first);
  return {
    found: fam.length,
    otherMatches: hits.filter((h) => familyKey(h) !== key).slice(0, 10).map((h) => `${h.developer} / ${h.name}`),
    name: first.name,
    developer: first.developer,
    category: [first.category, first.subcategory].filter(Boolean).join(' / ') || null,
    updateApp: companionName(first),
    source: first.registry && first.registry.updateUrl ? {
      url: first.registry.updateUrl,
      readsVersion: !!first.registry.versionRegex,
      addedByUser: !!first.sourceAddedByUser,
    } : null,
    files: fam.map((i) => ({ ...slim(i), path: i.path, sizeMB: i.sizeBytes ? Math.round(i.sizeBytes / 1e5) / 10 : null,
      macOS: i.osCompat ? i.osCompat.status : null, hidden: i._hidden || undefined })),
    projects: { count: new Set(use.map((u) => u.path)).size, examples: use.slice(0, 10) },
    notes: first.notes || undefined,
  };
}

function explainStatus(idx, { query }) {
  const hits = findItems(idx, query);
  if (!hits.length) return { found: 0 };
  return hits.slice(0, 8).map((it) => {
    const u = it._update || {};
    const reg = it.registry || {};
    const app = companionName(it);
    let why;
    switch (it._bucket) {
      case 'outdated':
        why = `Installed ${it.version}, the source says ${u.latestVersion}.` +
          (isMajorUpgrade(it, u) ? ' That is a new major version, usually a paid upgrade.' : '') +
          (app ? ` Update it in ${app}.` : ' There is no update app, so it is a download from the developer.');
        break;
      case 'ignored': why = 'There is a newer version, but the user chose to ignore it.'; break;
      case 'current': why = u.status === 'ahead'
        ? `Installed ${it.version} is newer than the ${u.latestVersion} the source publishes — the page lags the release.`
        : `Installed ${it.version} matches the latest the source publishes.`; break;
      case 'manual': why = 'Plugr has a page for it but cannot read a version number there, so it has to be checked by hand.'; break;
      case 'failed': why = `The check failed: ${u.message || u.status}.`; break;
      case 'nosource': why = 'Plugr has no update source for it yet.'; break;
      default: why = 'Not an update-checkable product (uninstaller, helper, shell).';
    }
    return {
      name: it.name, developer: it.developer, format: it.format, status: it._bucket, explanation: why,
      checkedAgainst: u.updateUrl || reg.updateUrl || null,
      sourceFrom: it.sourceAddedByUser ? 'user' : (reg.registrySourceLevel ? `plugr registry (${reg.registrySourceLevel})` : (it.sparkleFeedUrl ? 'app update feed' : null)),
      matchedRegistryEntry: reg.matchedProduct || null,
    };
  });
}

function findCleanup(idx, { kind = 'all', limit = 300 } = {}) {
  const vis = idx.items.filter((i) => !i._hidden);
  const out = {};
  const pack = (arr) => ({ count: arr.length, sizeGB: Math.round(arr.reduce((a, i) => a + (i.sizeBytes || 0), 0) / 1e8) / 10,
    items: arr.slice(0, limit).map((i) => ({ ...slim(i), path: i.path, usedInProjects: projectUsageFor(idx, i).length })) });
  if (kind === 'all' || kind === 'duplicates') out.duplicates = pack(vis.filter((i) => i.duplicate && i.duplicate.status === 'duplicate'));
  if (kind === 'all' || kind === 'old-versions') out.oldVersions = pack(vis.filter((i) => i.duplicate && i.duplicate.status === 'superseded'));
  if (kind === 'all' || kind === 'format-leftovers') {
    const fk = (i) => familyKey({ ...i, name: String(i.name || '').replace(/\b(?:VST3|VST2|VST|AAX|AudioUnit|AU|CLAP)\b/gi, ' ') });
    const v3 = new Set(vis.filter((i) => i.format === 'VST3').map(fk).filter(Boolean));
    out.vst2WithVst3Copy = pack(vis.filter((i) => i.format === 'VST2' && v3.has(fk(i))));
  }
  if (kind === 'all' || kind === 'intel-only') {
    out.stopsWorkingOnMacOS28 = pack(vis.filter((i) => i.osCompat && i.osCompat.status === 'rosetta'));
    out.intelLeftovers = pack(vis.filter((i) => i.osCompat && i.osCompat.status === 'rosetta-dupe'));
  }
  out.note = 'Nothing here is removed by the connector. "usedInProjects" counts scanned DAW projects that reference the plugin by name.';
  return out;
}

function projectUsage(idx, { query }) {
  const hits = findItems(idx, query);
  if (!hits.length) return { found: 0 };
  const use = projectUsageFor(idx, hits[0]);
  const byProject = new Map();
  for (const u of use) {
    if (!byProject.has(u.path)) byProject.set(u.path, { project: u.project, daw: u.daw, lastModified: u.lastModified, formats: new Set() });
    if (u.format) byProject.get(u.path).formats.add(u.format);
  }
  return { plugin: hits[0].name, developer: hits[0].developer, projects: [...byProject.values()]
    .map((p) => ({ ...p, formats: [...p.formats] }))
    .sort((a, b) => String(b.lastModified).localeCompare(String(a.lastModified))) };
}

const TOOLS = {
  get_summary: getSummary,
  list_updates: listUpdates,
  list_update_apps: listUpdateApps,
  get_plugin: getPlugin,
  explain_status: explainStatus,
  find_cleanup: findCleanup,
  project_usage: projectUsage,
};

module.exports = { buildIndex, TOOLS, _internal: { bucketOf, isMajorUpgrade, familyKey } };
