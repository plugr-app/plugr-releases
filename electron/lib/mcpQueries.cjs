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

const stripFormat = (s) => String(s || '').replace(/\b(?:VST3|VST2|VST|AAX|AudioUnit|AU|CLAP)\b/gi, ' ');
// One product across formats AND its standalone app: "Invisible_Limiter"
// (VST3) and "Invisible Limiter" (AU) are the same thing to a user.
const productKey = (it) => `${norm(it.developer)}|${norm(stripFormat(it.name))}`;

// Built-in project statuses (src/components/ProjectsView.jsx). The user's
// own list, when they made one, replaces these.
const DEFAULT_PROJECT_STATUSES = [
  { id: 'rough', label: 'Rough Concept' },
  { id: 'inprogress', label: 'In Progress' },
  { id: 'mixing', label: 'Needs Mixing' },
  { id: 'mastering', label: 'Needs Mastering' },
  { id: 'finished', label: 'Finished' },
  { id: 'released', label: 'Released' },
];

/** Merge overrides + user sources into items, the parts the connector needs. */
function buildIndex(cache, projectStore, { companionFor, usage: usageSnapshot } = {}) {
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

  const store = projectStore || {};
  const projects = ((store.projectLibrary && store.projectLibrary.projects) || []).filter((p) => p && !p.missing);
  const projById = new Map(projects.map((p) => [p.id, p]));

  // Which projects use each installed file. Preferred source: the snapshot
  // the renderer sends from its project matcher (identifier-based, the
  // same numbers the Projects tab shows). Fallback when the window hasn't
  // sent one yet: match plugin names, which misses renamed plugins.
  const itemProjects = new Map(); // itemId -> Set(projectId)
  const byItem = usageSnapshot && usageSnapshot.byItem;
  if (byItem && typeof byItem === 'object') {
    for (const [id, ids] of Object.entries(byItem)) itemProjects.set(id, new Set((ids || []).filter((x) => projById.has(x))));
  } else {
    const byName = new Map();
    for (const it of items) { const k = norm(stripFormat(it.name)); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(it.id); }
    for (const p of projects) {
      for (const pl of p.plugins || []) {
        for (const id of byName.get(norm(stripFormat(pl.name))) || []) {
          if (!itemProjects.has(id)) itemProjects.set(id, new Set());
          itemProjects.get(id).add(p.id);
        }
      }
    }
  }

  // Products: every format of one plugin, plus its app.
  const products = new Map();
  for (const it of items) {
    const k = productKey(it);
    let g = products.get(k);
    if (!g) { g = { key: k, items: [], projects: new Set() }; products.set(k, g); }
    g.items.push(it);
    for (const pid of itemProjects.get(it.id) || []) g.projects.add(pid);
  }
  for (const g of products.values()) {
    // Prefer the plugin spelling without underscores, then the shortest.
    const names = g.items.filter((i) => i.format !== 'App').map((i) => i.name);
    const pool = names.length ? names : g.items.map((i) => i.name);
    g.name = pool.slice().sort((a, b) => (a.includes('_') - b.includes('_')) || a.length - b.length)[0];
    const first = g.items.find((i) => i.category) || g.items[0];
    g.developer = g.items[0].developer || null;
    g.category = first.category || null;
    g.subcategory = first.subcategory || null;
    g.tags = [...new Set(g.items.flatMap((i) => Array.isArray(i.tags) ? i.tags : []))];
    g.favorite = g.items.some((i) => i.favorite);
    g.hidden = g.items.every((i) => i._hidden);
    g.formats = [...new Set(g.items.map((i) => i.format))];
    let last = null;
    for (const pid of g.projects) { const m = projById.get(pid).lastModified; if (m && (!last || m > last)) last = m; }
    g.lastUsed = last;
  }
  const productOf = new Map();
  for (const g of products.values()) for (const it of g.items) productOf.set(it.id, g);

  // Project -> products (for get_project and plugin filters on projects).
  const projectProducts = new Map();
  for (const g of products.values()) {
    for (const pid of g.projects) {
      if (!projectProducts.has(pid)) projectProducts.set(pid, new Set());
      projectProducts.get(pid).add(g);
    }
  }

  return {
    items, projects, projById, itemProjects, products, productOf, projectProducts,
    usageSource: byItem ? 'plugr-matcher' : 'name-match',
    projectTags: store.projectTags || {},
    projectNotes: store.projectNotes || {},
    projectRatings: store.projectRatings || {},
    projectStatuses: store.projectStatuses || {},
    statusList: (Array.isArray(store.customStatuses) && store.customStatuses.length ? store.customStatuses : DEFAULT_PROJECT_STATUSES)
      .map((x) => ({ id: x.id, label: x.label })),
    scannedAt: cache && cache.library && cache.library.scannedAt,
    checkedAt: cache && cache.updatesCheckedAt,
  };
}

function slim(it) {
  const u = it._update || {};
  const reg = it.registry || {};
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
    // Where to get it when no update app handles it.
    downloadPage: it._bucket === 'outdated' && !companionName(it) ? (reg.downloadUrl || reg.updateUrl || u.updateUrl || null) : undefined,
  };
}

const label = (g) => (g.developer && g.developer !== 'Unknown' ? `${g.developer} ${g.name}` : g.name);

// Resolve a name to ONE product. Returns { product } or { error, candidates }.
// Explains a miss instead of returning an empty result: "Pro-Q 3" isn't
// installed but Pro-Q 4 is; "Auto-Tune" is spelled "AutoTune" here.
function resolveProduct(idx, query) {
  const q = String(query || '').trim();
  if (!q) return { error: 'Give a plugin name.' };
  const byId = idx.items.find((i) => i.id === q);
  if (byId) return { product: idx.productOf.get(byId.id) };
  const nq = norm(q);
  if (nq.length < 2) return { error: `"${q}" is too short to look up. Give more of the plugin's name.` };
  const all = [...idx.products.values()];
  const tiers = [
    (g) => norm(g.name) === nq || norm(label(g)) === nq || g.items.some((i) => norm(stripFormat(i.name)) === nq),
    (g) => norm(g.name).startsWith(nq) || norm(label(g)).startsWith(nq),
    (g) => norm(g.name).includes(nq) || norm(label(g)).includes(nq),
  ];
  for (const t of tiers) {
    const hits = all.filter(t);
    if (hits.length === 1) return { product: hits[0] };
    if (hits.length > 1) {
      // A developer name isn't ambiguous, it's a different question.
      const devHits = all.filter((g) => norm(g.developer) === nq);
      if (devHits.length) return { error: `"${q}" is a developer. Use list_plugins with developer "${devHits[0].developer}".`, candidates: devHits.slice(0, 25).map(label) };
      return { error: `"${q}" matches ${hits.length} plugins. Use one of these names.`, candidates: hits.sort((a, b) => b.projects.size - a.projects.size).slice(0, 25).map(label) };
    }
  }
  const devHits = all.filter((g) => norm(g.developer) === nq || norm(g.developer).startsWith(nq));
  if (devHits.length) return { error: `"${q}" is a developer, not a plugin. Use list_plugins with developer "${devHits[0].developer}".`, candidates: devHits.slice(0, 25).map(label) };
  // Near misses: same name without its version number, or most shared characters.
  const base = nq.replace(/v?\d+$/, '');
  const near = all.filter((g) => base.length >= 3 && norm(g.name).replace(/v?\d+$/, '') === base);
  if (near.length) return { error: `"${q}" isn't installed. Plugr has ${near.map((g) => `${label(g)} (${g.items[0].version || 'unknown version'})`).join(', ')}.`, candidates: near.map(label) };
  const grams = (x) => { const o = new Set(); for (let k = 0; k < x.length - 2; k++) o.add(x.slice(k, k + 3)); return o; };
  const gq = grams(nq);
  const scored = all.map((g) => { const gn = grams(norm(g.name)); let c = 0; for (const x of gq) if (gn.has(x)) c++; return [c / Math.max(1, gq.size), g]; })
    .filter(([sc]) => sc >= 0.5).sort((a, b) => b[0] - a[0]).slice(0, 5);
  if (scored.length) return { error: `Nothing installed is called "${q}". Closest: ${scored.map(([, g]) => label(g)).join(', ')}.`, candidates: scored.map(([, g]) => label(g)) };
  return { error: `"${q}" isn't in this Plugr library, so it's probably not installed.` };
}

// Kept for tools that list every file matching a name.
function findItems(idx, query) {
  const r = resolveProduct(idx, query);
  return r.product ? r.product.items : [];
}

function projectRow(idx, p) {
  const statusId = idx.projectStatuses[p.id] || null;
  const st = statusId ? idx.statusList.find((x) => x.id === statusId) : null;
  return {
    id: p.id,
    name: p.name,
    daw: p.dawType || null,
    modified: p.lastModified || null,
    folder: p.path ? p.path.split('/').slice(-3, -1).join('/') : null,
    status: st ? st.label : (statusId || null),
    tags: idx.projectTags[p.id] || [],
    rating: idx.projectRatings[p.id] || null,
    tempo: p.tempo || null,
    key: p.key || null,
    plugins: (idx.projectProducts.get(p.id) || new Set()).size,
  };
}

function productRow(g) {
  const sts = new Set(g.items.map((i) => i._bucket).filter(Boolean));
  return {
    name: g.name,
    developer: g.developer,
    category: g.category,
    subcategory: g.subcategory,
    formats: g.formats,
    projects: g.projects.size,
    lastUsed: g.lastUsed ? g.lastUsed.slice(0, 10) : null,
    tags: g.tags.length ? g.tags : undefined,
    favorite: g.favorite || undefined,
    hidden: g.hidden || undefined,
    updateStatus: sts.has('outdated') ? 'outdated' : [...sts][0] || null,
  };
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

function projectCountFor(idx, it) {
  return (idx.itemProjects.get(it.id) || new Set()).size;
}

function getPlugin(idx, { query }) {
  const r = resolveProduct(idx, query);
  if (!r.product) return { found: 0, message: r.error, candidates: r.candidates };
  const g = r.product;
  const first = g.items.find((i) => i.registry && i.registry.updateUrl) || g.items[0];
  const recent = [...g.projects].map((id) => idx.projById.get(id))
    .sort((a, b) => String(b.lastModified).localeCompare(String(a.lastModified))).slice(0, 8);
  return {
    name: g.name,
    developer: g.developer,
    category: [g.category, g.subcategory].filter(Boolean).join(' / ') || null,
    tags: g.tags,
    favorite: g.favorite,
    hidden: g.hidden,
    notes: g.items.map((i) => i.notes).find(Boolean) || null,
    updateApp: companionName(first),
    source: first.registry && first.registry.updateUrl ? {
      url: first.registry.updateUrl,
      downloadPage: first.registry.downloadUrl || null,
      readsVersion: !!first.registry.versionRegex,
      addedByUser: !!first.sourceAddedByUser,
    } : null,
    files: g.items.map((i) => ({ ...slim(i), path: i.path, sizeMB: i.sizeBytes ? Math.round(i.sizeBytes / 1e5) / 10 : null,
      macOS: i.osCompat ? i.osCompat.status : null, hidden: i._hidden || undefined })),
    projects: { count: g.projects.size, lastUsed: g.lastUsed, recent: recent.map((p) => ({ name: p.name, modified: p.lastModified, daw: p.dawType })) },
  };
}

function explainStatus(idx, { query }) {
  const r = resolveProduct(idx, query);
  if (!r.product) return { found: 0, message: r.error, candidates: r.candidates };
  const hits = r.product.items;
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
    items: arr.slice(0, limit).map((i) => ({ ...slim(i), path: i.path, usedInProjects: projectCountFor(idx, i) })) });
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
  out.note = 'Nothing here is removed by the connector. "usedInProjects" counts scanned DAW projects that use that exact file.';
  return out;
}

function projectUsage(idx, { query, limit = 100 } = {}) {
  const r = resolveProduct(idx, query);
  if (!r.product) return { found: 0, message: r.error, candidates: r.candidates };
  const g = r.product;
  const rows = [...g.projects].map((id) => idx.projById.get(id)).filter(Boolean)
    .sort((a, b) => String(b.lastModified).localeCompare(String(a.lastModified)));
  return { plugin: label(g), projectCount: rows.length, truncated: rows.length > limit, projects: rows.slice(0, limit).map((p) => projectRow(idx, p)) };
}

const sinceFilter = (since, before) => (p) =>
  (!since || (p.lastModified && p.lastModified >= since)) && (!before || (p.lastModified && p.lastModified < before));

// The whole library as products, filtered and ranked. This is the tool for
// "what do I use most", "which synths have I never used", "everything
// tagged X".
function listPlugins(idx, { category, subcategory, developer, tag, favorite, format, search, usage, since, sortBy = 'projects', limit = 50, includeHidden = false } = {}) {
  const inRange = sinceFilter(since);
  let rows = [...idx.products.values()].filter((g) => includeHidden || !g.hidden);
  if (category) rows = rows.filter((g) => norm(g.category) === norm(category));
  if (subcategory) rows = rows.filter((g) => norm(g.subcategory) === norm(subcategory));
  if (developer) rows = rows.filter((g) => norm(g.developer).includes(norm(developer)));
  if (tag) rows = rows.filter((g) => g.tags.some((t) => norm(t) === norm(tag)));
  if (favorite === true) rows = rows.filter((g) => g.favorite);
  if (format) rows = rows.filter((g) => g.formats.some((f) => norm(f) === norm(format)));
  if (search) rows = rows.filter((g) => norm(label(g)).includes(norm(search)));
  const count = (g) => (since ? [...g.projects].filter((id) => inRange(idx.projById.get(id))).length : g.projects.size);
  if (usage === 'used') rows = rows.filter((g) => count(g) > 0);
  if (usage === 'unused') rows = rows.filter((g) => count(g) === 0 && !g.formats.every((f) => f === 'App'));
  const sorters = {
    projects: (a, b) => count(b) - count(a) || label(a).localeCompare(label(b)),
    recent: (a, b) => String(b.lastUsed || '').localeCompare(String(a.lastUsed || '')),
    name: (a, b) => label(a).localeCompare(label(b)),
    size: (a, b) => b.items.reduce((s, i) => s + (i.sizeBytes || 0), 0) - a.items.reduce((s, i) => s + (i.sizeBytes || 0), 0),
  };
  rows.sort(sorters[sortBy] || sorters.projects);
  return {
    total: rows.length,
    truncated: rows.length > limit,
    projectsScanned: idx.projects.length,
    plugins: rows.slice(0, limit).map((g) => ({ ...productRow(g), projects: count(g) })),
    note: since ? `Project counts only include projects modified since ${since}.` : undefined,
  };
}

// How the user's projects break down by plugin type (or developer):
// "what are my favorite kinds of plugins, and which do I rarely use".
function usageByType(idx, { groupBy = 'subcategory', since, top = 5 } = {}) {
  const inRange = sinceFilter(since);
  const projs = idx.projects.filter(inRange);
  const inScope = new Set(projs.map((p) => p.id));
  const groups = new Map();
  for (const g of idx.products.values()) {
    if (g.hidden || g.formats.every((f) => f === 'App')) continue;
    const k = groupBy === 'developer' ? (g.developer || 'Unknown')
      : groupBy === 'category' ? (g.category || 'Uncategorized')
        : [g.category, g.subcategory].filter(Boolean).join(' / ') || 'Uncategorized';
    if (!groups.has(k)) groups.set(k, { group: k, owned: 0, used: 0, projects: new Set(), plugins: [] });
    const row = groups.get(k);
    const ps = [...g.projects].filter((id) => inScope.has(id));
    row.owned++;
    if (ps.length) row.used++;
    for (const id of ps) row.projects.add(id);
    row.plugins.push([label(g), ps.length]);
  }
  const out = [...groups.values()].map((r) => ({
    group: r.group,
    pluginsOwned: r.owned,
    pluginsUsed: r.used,
    projectsUsingAny: r.projects.size,
    shareOfProjects: projs.length ? Math.round((r.projects.size / projs.length) * 100) : 0,
    mostUsed: r.plugins.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, top).map(([name, n]) => ({ name, projects: n })),
    neverUsed: r.plugins.filter(([, n]) => n === 0).length,
  })).sort((a, b) => b.projectsUsingAny - a.projectsUsingAny);
  return {
    projectsCounted: projs.length,
    since: since || null,
    groups: out,
    note: 'Counts third-party plugins only: DAW built-in devices (Ableton\'s own EQ Eight, Reverb, etc.) aren\'t tracked, so types the user covers with stock devices will look under-used. Each saved project file counts once, including old versions of the same song.',
  };
}

function listProjects(idx, { search, plugin, tag, status, untagged, daw, folder, since, before, sortBy = 'modified', limit = 50 } = {}) {
  let rows = idx.projects.filter(sinceFilter(since, before));
  if (search) rows = rows.filter((p) => norm(p.name).includes(norm(search)));
  if (folder) rows = rows.filter((p) => norm(p.path).includes(norm(folder)));
  if (daw) rows = rows.filter((p) => norm(p.dawType) === norm(daw));
  if (tag) rows = rows.filter((p) => (idx.projectTags[p.id] || []).some((t) => norm(t) === norm(tag)));
  if (untagged) rows = rows.filter((p) => !(idx.projectTags[p.id] || []).length);
  if (status) {
    const want = norm(status);
    const st = idx.statusList.find((x) => norm(x.id) === want || norm(x.label) === want);
    if (want === 'none') rows = rows.filter((p) => !idx.projectStatuses[p.id]);
    else rows = rows.filter((p) => st && idx.projectStatuses[p.id] === st.id);
  }
  if (plugin) {
    const r = resolveProduct(idx, plugin);
    if (!r.product) return { found: 0, message: r.error, candidates: r.candidates };
    rows = rows.filter((p) => r.product.projects.has(p.id));
  }
  const sorters = {
    modified: (a, b) => String(b.lastModified).localeCompare(String(a.lastModified)),
    name: (a, b) => String(a.name).localeCompare(String(b.name)),
    plugins: (a, b) => (idx.projectProducts.get(b.id) || new Set()).size - (idx.projectProducts.get(a.id) || new Set()).size,
  };
  rows.sort(sorters[sortBy] || sorters.modified);
  return {
    total: rows.length,
    truncated: rows.length > limit,
    statuses: idx.statusList.map((x) => x.label),
    projects: rows.slice(0, limit).map((p) => projectRow(idx, p)),
  };
}

function getProject(idx, { query }) {
  const q = String(query || '').trim();
  if (!q) return { found: 0, message: 'Give a project name or id.' };
  let hits = idx.projects.filter((p) => p.id === q);
  if (!hits.length) hits = idx.projects.filter((p) => norm(p.name) === norm(q));
  if (!hits.length) hits = idx.projects.filter((p) => norm(p.name).includes(norm(q)));
  if (!hits.length) return { found: 0, message: `No scanned project matches "${q}".` };
  if (hits.length > 1) {
    return { found: hits.length, message: 'Several projects match. Pass one id.', candidates: hits.slice(0, 25).map((p) => projectRow(idx, p)) };
  }
  const p = hits[0];
  const prods = [...(idx.projectProducts.get(p.id) || [])];
  const unmatched = (p.plugins || []).filter((pl) => !prods.some((g) => g.items.some((i) => norm(stripFormat(i.name)) === norm(stripFormat(pl.name)))));
  return {
    ...projectRow(idx, p),
    path: p.path,
    dawVersion: p.dawVersion || null,
    notes: idx.projectNotes[p.id] || null,
    plugins: prods.map((g) => ({ name: label(g), category: [g.category, g.subcategory].filter(Boolean).join(' / ') || null })).sort((a, b) => a.name.localeCompare(b.name)),
    notInstalledOrUnmatched: unmatched.slice(0, 40).map((pl) => pl.name),
  };
}

const TOOLS = {
  get_summary: getSummary,
  list_updates: listUpdates,
  list_update_apps: listUpdateApps,
  get_plugin: getPlugin,
  explain_status: explainStatus,
  find_cleanup: findCleanup,
  project_usage: projectUsage,
  list_plugins: listPlugins,
  usage_by_type: usageByType,
  list_projects: listProjects,
  get_project: getProject,
};

module.exports = { buildIndex, TOOLS, DEFAULT_PROJECT_STATUSES, _internal: { bucketOf, isMajorUpgrade, familyKey, resolveProduct, productKey } };
