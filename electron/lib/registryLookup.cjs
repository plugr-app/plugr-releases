// Loaders / lookups against developerRegistry.json.
//
// Two questions this module answers, given a discovered bundle:
//   1. Which developer is this from?
//   2. Is there a specific product entry that gives us a category override
//      and/or update URL?

const path = require('node:path');
const fs = require('node:fs');

let cachedRegistry = null;
let cachedDevPrefixes = null;
let cachedAliasEntries = null;

function loadRegistry() {
  if (cachedRegistry) return cachedRegistry;
  const file = path.join(__dirname, 'developerRegistry.json');
  const raw = fs.readFileSync(file, 'utf8');
  const reg = JSON.parse(raw);

  // Overlay community patches if present. This file is written by
  // community.cjs after a successful fetch from the additions feed.
  // Patches can correct companion-app names, bundle IDs, paths, and
  // legacy aliases — letting renames (e.g. Slate Digital Connect →
  // Complete Access Hub) propagate to installed Plugr clients without
  // shipping a new app version.
  try {
    const patchesFile = path.join(__dirname, 'communityPatches.json');
    if (fs.existsSync(patchesFile)) {
      const payload = JSON.parse(fs.readFileSync(patchesFile, 'utf8'));
      const patches = Array.isArray(payload && payload.patches) ? payload.patches : [];
      let applied = 0;
      for (const patch of patches) {
        if (!patch || typeof patch !== 'object') continue;
        const dev = reg.developers && reg.developers[patch.developer];
        if (!dev || !patch.set || typeof patch.set !== 'object') continue;
        for (const [k, v] of Object.entries(patch.set)) {
          dev[k] = v;
        }
        applied += 1;
      }
      if (applied > 0) {
        console.log(`[registry] applied ${applied} community patch(es) from communityPatches.json`);
      }
    }
  } catch (err) {
    // Patches are best-effort; never block registry load on a bad overlay.
    console.warn('[registry] community patch overlay failed:', err && err.message);
  }

  cachedRegistry = reg;
  return cachedRegistry;
}

/**
 * Drop all in-memory caches and force the next lookup to re-read the
 * registry file from disk. Called at the start of every scan so that
 * registry edits made between scans (during `npm run dev` development,
 * or after the user adds entries via the in-app flow) take effect
 * without restarting the Electron main process.
 */
let notCheckableRe = null;

function invalidateRegistryCache() {
  cachedRegistry = null;
  cachedDevPrefixes = null;
  cachedAliasEntries = null;
  notCheckableRe = null;
}

function getDeveloperPrefixes() {
  if (cachedDevPrefixes) return cachedDevPrefixes;
  const reg = loadRegistry();
  const list = [];
  for (const [devName, dev] of Object.entries(reg.developers || {})) {
    for (const prefix of [].concat(dev.identifierPrefix || [])) { // a bare string would iterate per character
      list.push({ prefix: prefix.toLowerCase(), developer: devName });
    }
  }
  // App publishers (Adobe, Microsoft, Apple) — primarily for /Applications
  // scanning so we can light up their Creative Cloud / AutoUpdate / App
  // Store companion buttons on those items.
  for (const [devName, pub] of Object.entries(reg.appPublishers || {})) {
    for (const prefix of [].concat(pub.identifierPrefix || [])) {
      list.push({ prefix: prefix.toLowerCase(), developer: devName });
    }
  }
  // Bare shortcuts (less specific). These are last-resort.
  for (const [prefix, devName] of Object.entries(reg.identifierShortcuts || {})) {
    list.push({ prefix: prefix.toLowerCase(), developer: devName });
  }
  // Sort longest prefix first so more-specific wins.
  list.sort((a, b) => b.prefix.length - a.prefix.length);
  cachedDevPrefixes = list;
  return list;
}

/**
 * Look up a developer entry by NAME. Tries exact match first, then a
 * trimmed + case-insensitive fallback — because cross-format / case-fold
 * passes can normalize names to forms that differ in case or carry stray
 * whitespace from copyright strings (e.g., "Native Instruments " with a
 * trailing space, or "izotope" all-lowercase). Without these fallbacks,
 * those items lose their companion-app association.
 */
function getDeveloperEntry(developerName) {
  if (!developerName) return null;
  const reg = loadRegistry();
  const devs = reg.developers || {};
  const pubs = reg.appPublishers || {};
  // 1. Exact match.
  if (devs[developerName]) return devs[developerName];
  if (pubs[developerName]) return pubs[developerName];
  // 2. Trimmed + case-insensitive fallback (also normalizes NBSP and
  //    other unicode whitespace that sometimes shows up in plist text).
  const norm = developerName.replace(/[\s ]+/g, ' ').trim().toLowerCase();
  if (!norm) return null;
  for (const [k, v] of Object.entries(devs)) {
    if (k.replace(/[\s ]+/g, ' ').trim().toLowerCase() === norm) return v;
  }
  for (const [k, v] of Object.entries(pubs)) {
    if (k.replace(/[\s ]+/g, ' ').trim().toLowerCase() === norm) return v;
  }
  return null;
}

function getAliasEntries() {
  if (cachedAliasEntries) return cachedAliasEntries;
  const reg = loadRegistry();
  const aliases = reg.developerAliases || {};
  const list = [];
  for (const [variant, canonical] of Object.entries(aliases)) {
    if (variant.startsWith('_')) continue;        // skip _comment
    list.push({ variant: variant.toLowerCase(), canonical });
  }
  // Longest first so "w. a. production" beats "w.a." beats "w.a"
  list.sort((a, b) => b.variant.length - a.variant.length);
  cachedAliasEntries = list;
  return list;
}

/**
 * Apply the aliases map to a free-text developer name (case-insensitive
 * substring match — first hit wins, longest-first).
 */
function applyDeveloperAlias(name) {
  if (!name) return name;
  // Normalize whitespace (including non-breaking spaces sometimes found
  // in plist copyright strings) and case-fold for matching. Aliases
  // themselves are matched against the lowercased, whitespace-normalized
  // copy of the input.
  const norm = name.replace(/[\s ]+/g, ' ').trim().toLowerCase();
  for (const { variant, canonical } of getAliasEntries()) {
    if (norm.includes(variant)) return canonical;
  }
  return name.trim();
}

function findDeveloperByIdentifier(identifier) {
  if (!identifier) return null;
  const id = identifier.toLowerCase();
  for (const { prefix, developer } of getDeveloperPrefixes()) {
    if (id.startsWith(prefix) || id.includes(prefix)) return developer;
  }
  return null;
}

/**
 * Try to match a plugin name to a productMatchers entry. The registry uses
 * lenient prefix matching: "Pro-Q 3" matches "Pro-Q".
 *
 * Looks at both developers[devName].productMatchers and
 * appPublishers[devName].productMatchers — apps like Logic Pro live under
 * appPublishers (because Apple is the publisher) but still need product
 * mappings for DAW recognition.
 *
 * Matches in two passes:
 *   1. Strict: lowercased includes() against the registry key — preserves
 *      the legacy behavior, so existing matches keep working.
 *   2. Normalized fallback: both sides stripped of non-alphanumeric chars
 *      and lowercased. This lets a single key like "Cyclic Panner" match
 *      every separator variant ("Cyclic_Panner", "Cyclic-Panner", "Cyclic
 *      Panner") that scanners emit across VST3/AU/VST2 of the same plugin.
 */
function findProductEntry(developerName, pluginName) {
  if (!developerName || !pluginName) return null;
  const reg = loadRegistry();
  let dev =
    (reg.developers && reg.developers[developerName]) ||
    (reg.appPublishers && reg.appPublishers[developerName]) ||
    null;
  // Fall back to alias-based lookup when the developer name doesn't
  // match a registered key directly (e.g. "zplane.development" →
  // "Zplane"). This keeps cross-format / case-fold drift in the
  // scanner output from breaking productMatchers attribution.
  if (!dev) {
    const canonical = applyDeveloperAlias(developerName);
    if (canonical && canonical !== developerName) {
      dev =
        (reg.developers && reg.developers[canonical]) ||
        (reg.appPublishers && reg.appPublishers[canonical]) ||
        null;
    }
  }
  if (!dev || !dev.productMatchers) return null;

  const lowerName = pluginName.toLowerCase();
  // Prefer longest match (more specific wins).
  const keys = Object.keys(dev.productMatchers).sort((a, b) => b.length - a.length);
  // Pass 1: strict lowercased includes() — same as before.
  // NOTE: a pass-1 hit is only returned IMMEDIATELY when it carries an
  // updateUrl. Keys overlap ("BC Gain" and "BC Gain 3 (Stereo)" both
  // match "BC Gain 3 AAX(Stereo)"), and the shorter, source-less key used
  // to win and short-circuit pass 2, leaving the plugin with no source
  // even though a sibling key had one. Remember the first hit and keep
  // looking; prefer whichever match actually has a source.
  let loose = null;
  // Every key that matched, longest first. Version-qualified keys
  // ("FabFilter Pro-C 2", "Saturn 2") exist to carry a SOURCE and usually
  // have no category, while the bare product key ("Pro-C", "Saturn") has
  // one. Without this the winning versioned key left the plugin
  // uncategorized and the scanner's heuristic guessed (Pro-C 2, Pro-L 2,
  // Pro-MB and Saturn 2 all came out as "EQ").
  const hits = [];
  const withCategory = (hit) => {
    if (!hit || hit.category) return hit;
    const n = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    // Only when the plugin IS the matched product, not a module of it:
    // "Nectar 4 Compressor" matching "Nectar 4" must not become Pitch.
    const nk = n(hit.matchedKey), nn = n(pluginName);
    if (!(nk === nn || nk.endsWith(nn) || nn.endsWith(nk))) return hit;
    // The donor is the same product's bare key: drop a leading developer
    // name, a trailing "(Mono)"-style variant and a trailing version.
    let base = String(hit.matchedKey);
    if (developerName && base.toLowerCase().startsWith(String(developerName).toLowerCase() + ' ')) base = base.slice(String(developerName).length + 1);
    base = base.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+v?\d+(?:\.\d+)*$/i, '').trim();
    if (!base || base === hit.matchedKey) return hit;
    const donorKey = keys.find((k) => k.toLowerCase() === base.toLowerCase());
    const donor = donorKey && dev.productMatchers[donorKey];
    return donor && donor.category ? { ...hit, category: donor.category, subcategory: donor.subcategory || null } : hit;
  };
  for (const key of keys) {
    if (lowerName.includes(key.toLowerCase())) {
      const hit = { matchedKey: key, ...dev.productMatchers[key] };
      hits.push(hit);
      if (hit.updateUrl) return withCategory(hit);
      if (!loose) loose = hit;
    }
  }
  // Pass 2: normalized fallback. Strip everything that isn't a letter or
  // number, then compare. Catches separator drift between formats.
  //
  // Standalone FORMAT tokens are dropped first, on both sides, because
  // several vendors bake the format into the plugin name: Blue Cat ships
  // "BC Chorus 4 AAX(Mono)" next to "BC Chorus 4 VST3(Mono)" and
  // "BC Chorus 4 (Mono)", so a registry key written from one format's
  // spelling missed the others entirely. Word-boundary anchored so it
  // only removes the token itself — "AUDIO" keeps its AU, "CLAPTRAP" its
  // CLAP.
  const stripFormat = (s) =>
    String(s || '').replace(/\b(?:VST3|VST2|VST|AAX|AudioUnit|AU|CLAP)\b/gi, ' ');
  const norm = (s) => stripFormat(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const normName = norm(pluginName);
  if (normName) {
    for (const key of keys) {
      const normKey = norm(key);
      if (normKey && normName.includes(normKey)) {
        const hit = { matchedKey: key, ...dev.productMatchers[key] };
        hits.push(hit);
        if (hit.updateUrl) return withCategory(hit);
        if (!loose) loose = hit;
      }
    }
  }
  // Nothing with a source matched; fall back to the best name match we saw
  // (it still carries category/subcategory), exactly as before.
  return withCategory(loose);
}


/**
 * Build a registryEntry suitable for passing to categorize().
 * Combines developer + product info into a single record.
 */
function lookupRegistry({ identifier, pluginName, developerName }) {
  const developerFromId = findDeveloperByIdentifier(identifier);
  let developer = developerFromId;
  let productEntry = developer ? findProductEntry(developer, pluginName) : null;
  // Fallback: if the bundle IDENTIFIER didn't resolve to a registered
  // developer (or resolved to one that doesn't carry this product), try the
  // plugin's scanned developer NAME. This lets registry entries keyed by
  // developer name — e.g. the category-seed supplement, whose developers
  // often have no identifierPrefix — actually apply. Only adopted when it
  // yields a product match, so a stray name never mis-attributes a plugin.
  if (!productEntry && developerName) {
    const byName = findProductEntry(developerName, pluginName);
    if (byName) {
      productEntry = byName;
      // Canonicalize through developerAliases rather than adopting the
      // scanned string verbatim: vendors reach us under variant spellings
      // ("Acon Digital AS", "Josephlyncheski", "- Minimal Audio") and
      // reporting the variant splits one vendor across two cards, two
      // sidebar groups and two dedup families.
      if (!developer) developer = applyDeveloperAlias(developerName) || developerName;
    }
  }
  if (!developer && developerName) {
    // Same canonicalization for the case where NO product matched: the
    // variant name alone is enough to attribute the plugin, as long as the
    // canonical name is a developer we actually know.
    // Adopt the scanned name when it (or its alias) names a developer we
    // actually have an entry for. The alias-only form used to be the sole
    // path here, which meant a vendor with an entry but no identifierPrefix
    // and no productMatchers — common for the small vendors that only carry
    // a developer-level link — never resolved at all, so its source could
    // never apply.
    const canonical = applyDeveloperAlias(developerName);
    const candidate =
      (canonical && getDeveloperEntry(canonical)) ? canonical
      : (getDeveloperEntry(developerName) ? developerName : null);
    if (candidate) {
      developer = candidate;
      if (!productEntry) productEntry = findProductEntry(candidate, pluginName);
    }
  }
  const devEntry = developer ? getDeveloperEntry(developer) : null;
  if (!developer) return null;

  // Developer-level update source — FALLBACK ONLY.
  //
  // A few vendors ship their whole catalog on one version train from a
  // single installer, so every plugin reports the same bundle version and
  // one page carries it. Softube is the clearest case: all 400+ of its
  // plugins report e.g. 2.6.40, and softube.com/us/release-notes publishes
  // the current one. For those vendors a source on the DEVELOPER entry
  // covers every product — including ones no productMatcher names, and
  // ones the vendor releases after this registry shipped.
  //
  // Rules (read before adding `updateUrl` to a developer entry):
  //   1. It NEVER overrides a product's own source — product wins always.
  //   2. It is opt-in per developer: absent fields mean no change.
  //   3. ONLY add it to a vendor whose catalog genuinely shares one
  //      version. A vendor with per-product versions would get mass false
  //      "outdated"/"ahead" verdicts on every unmatched plugin. The test
  //      used when this landed: that vendor's working plugins all check
  //      against ONE url AND the installed versions across its items are
  //      near-uniform. Output failed this (its regex names one product);
  //      Acon Digital failed it (12 distinct versions across 64 items).
  const useDevSource = Boolean(
    devEntry && devEntry.updateUrl && !(productEntry && productEntry.updateUrl),
  );

  return {
    developer,
    homepage: devEntry && devEntry.homepage,
    downloadsUrl: devEntry && devEntry.downloadsUrl,
    supportUrl: devEntry && devEntry.supportUrl,
    companionApp: resolveCompanionApp(devEntry),
    category: productEntry && productEntry.category,
    subcategory: productEntry && productEntry.subcategory,
    updateUrl: useDevSource ? devEntry.updateUrl : (productEntry && productEntry.updateUrl),
    versionRegex: useDevSource
      ? (devEntry.versionRegex || '')
      : (productEntry && productEntry.versionRegex),
    // 'developer' when the source came from the developer-level fallback
    // above, 'product' when a productMatcher supplied it. Diagnostic: a
    // wrong dev-level source is otherwise hard to tell from a wrong
    // product one.
    registrySourceLevel: useDevSource
      ? 'developer'
      : (productEntry && productEntry.updateUrl ? 'product' : null),
    // `render: true` sends this source straight to the browser-rendered
    // fetch path (see renderFetch.cjs) instead of a plain HTTP read. Set
    // it only on vendors whose page is a bot check or JS-built; it costs
    // a hidden window and several seconds per URL.
    render: useDevSource
      ? Boolean(devEntry && devEntry.render)
      : Boolean((productEntry && productEntry.render) || (devEntry && devEntry.render)),
    // Optional per-product download page (release-notes page ≠ download
    // page). Surfaced so a promoted/bundled source can route the CTA the
    // same way a user-added one does.
    downloadUrl: useDevSource
      ? (devEntry.downloadUrl || null)
      : (productEntry && productEntry.downloadUrl),
    // Installed-version strings that are NOT the product's own version.
    // Some vendors ship one format whose Info.plist carries a fixed
    // wrapper version: every `com.arturia.aax.*` bundle in a 4498-item
    // library reports 1.4.6, across all 76 Arturia products, while the
    // VST3/AU/VST copies of the same plugins report the real one. Comparing
    // the placeholder produced 55 confident false "outdated" and 20 false
    // "ahead". Declared here (developer- or product-level, unioned) so the
    // checker can decline to compare instead of guessing. This is NOT a
    // source field: it applies whichever level the source came from.
    // Items that are not update-checkable AT ALL: uninstallers, AAX/AU/VST3
    // format shells, DigiTest, c4dpy, driver installers, the Chrome-generated
    // Workspace PWA shims. For these "no source" is the CORRECT answer, not a
    // gap — but they were counting as gaps in the UI and, now that gap
    // reporting is live, streaming into the community feed as noise from
    // every user who has them. Product-level only: it is a property of the
    // specific artifact, never of a whole vendor.
    notCheckable: Boolean(productEntry && productEntry.notCheckable),
    placeholderVersions: [
      ...((devEntry && devEntry.placeholderVersions) || []),
      ...((productEntry && productEntry.placeholderVersions) || []),
    ],
    // `versionPick: "max"` takes the HIGHEST version the pattern matches
    // anywhere on the page instead of the first one. For changelogs that
    // are not newest-first: Cradle's Nuclino release notes list 1.0 → 1.1.1
    // and then append 1.3.6 at the bottom, so first-match read 1.1.1.0 while
    // Cradle Hub was installing 1.3.8. Follows the level the source came from.
    versionPick: useDevSource
      ? ((devEntry && devEntry.versionPick) || null)
      : ((productEntry && productEntry.versionPick) || (devEntry && devEntry.versionPick) || null),
    // Vendor-documented "published X installs as Y" (see updateChecker
    // reportsAsMatch). Product-level only: it describes one product's build.
    versionReportsAs: (productEntry && productEntry.versionReportsAs) || null,
    // How the user actually gets the update when there is no companion app:
    // 'in-plugin' = the plug-in updates itself when opened in a DAW (Minimal
    // Audio); 'app' = a standalone app that updates itself on launch.
    updateMethod: (productEntry && productEntry.updateMethod) || (devEntry && devEntry.updateMethod) || null,
    matchedProduct: productEntry && productEntry.matchedKey,
  };
}

// Vendor-independent "this is not an updatable product" test, backed by the
// registry's top-level `notCheckable` block. It is keyed on the item NAME
// rather than a developer entry on purpose: several of these artifacts
// (`Uninstall Fresh Air`, `DigiTest`, `BackblazeRestore`) carry no bundle
// identifier and resolve to no developer at all, so a productMatcher could
// never reach them. Patterns are anchored; exact names are case-insensitive.
function isNotCheckableName(name) {
  const n = String(name || '').trim();
  if (!n) return false;
  const reg = loadRegistry();
  const spec = (reg && reg.notCheckable) || {};
  if ((spec.names || []).some((x) => String(x).toLowerCase() === n.toLowerCase())) return true;
  if (!notCheckableRe) {
    const pats = spec.namePatterns || [];
    notCheckableRe = pats.length ? new RegExp(pats.join('|'), 'i') : /$^/;
  }
  return notCheckableRe.test(n);
}


// ---------------------------------------------------------------------------
// Companion apps: ordered candidates, first one that can actually run wins.
//
// A vendor's update app can change hands (iZotope Product Portal → Native
// Access after the NI acquisition, and iZotope has since been sold again),
// and an old update app can stop being usable on a given Mac (the Portal is
// x86_64-only, so it needs Rosetta — and Rosetta goes away in macOS 28).
// So a developer entry may carry `companionApps: [ … ]` in order of
// preference. We pick the first one that is installed AND has a slice this
// Mac can execute. If none qualifies we fall back to the first candidate so
// the UI still names *something* the user can go and install.
//
// `companionApp` (singular) is kept on every entry as the primary choice so
// older Plugr builds, which only read that field, still get a sane answer.
// ---------------------------------------------------------------------------
const _companionRunnable = new Map();

function rosettaInstalled() {
  try { return fs.existsSync('/Library/Apple/usr/libexec/oah/libRosettaRuntime'); }
  catch { return false; }
}

function companionAppPath(app) {
  if (!app) return null;
  if (app.path && fs.existsSync(app.path)) return app.path;
  if (app.name) {
    const guess = path.join('/Applications', `${app.name}.app`);
    if (fs.existsSync(guess)) return guess;
  }
  return null;
}

function companionRunnable(app) {
  const appPath = companionAppPath(app);
  if (!appPath) return false;
  if (_companionRunnable.has(appPath)) return _companionRunnable.get(appPath);
  let ok = true; // unknown arch → assume runnable rather than hide it
  try {
    const macosDir = path.join(appPath, 'Contents', 'MacOS');
    const exe = fs.readdirSync(macosDir).map((f) => path.join(macosDir, f))
      .find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
    if (exe) {
      const { execFileSync } = require('node:child_process');
      const archs = String(execFileSync('lipo', ['-archs', exe], { timeout: 3000 })).trim().split(/\s+/);
      if (process.arch === 'arm64') {
        ok = archs.some((a) => a.startsWith('arm64')) || (archs.includes('x86_64') && rosettaInstalled());
      } else {
        ok = archs.includes('x86_64');
      }
    }
  } catch { /* leave ok = true */ }
  _companionRunnable.set(appPath, ok);
  return ok;
}

function resolveCompanionApp(devEntry) {
  if (!devEntry) return null;
  const list = Array.isArray(devEntry.companionApps) && devEntry.companionApps.length
    ? devEntry.companionApps
    : (devEntry.companionApp ? [devEntry.companionApp] : []);
  if (list.length <= 1) return list[0] || null;
  for (const app of list) if (companionRunnable(app)) return app;
  return list[0];
}

module.exports = {
  isNotCheckableName,
  loadRegistry,
  findDeveloperByIdentifier,
  findProductEntry,
  getDeveloperEntry,
  lookupRegistry,
  applyDeveloperAlias,
  invalidateRegistryCache,
  resolveCompanionApp,
};
