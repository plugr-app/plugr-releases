// Filesystem scanners.
//
// Walk the standard macOS plugin and application directories, identify
// bundles by file extension, read their Info.plist, categorize, and return
// a normalized record.
//
// We do NOT recurse into bundle internals — we just list each top-level
// bundle in its parent directory. Some plugin packages drop folders that
// contain multiple bundles (e.g. Native Instruments, Waves), so we recurse
// one extra level into "non-bundle" subfolders.

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { readBundleInfo } = require('./plistParser.cjs');
const { categorize, inferDeveloper } = require('./categorize.cjs');
const { lookupRegistry, getDeveloperEntry, findProductEntry, invalidateRegistryCache } = require('./registryLookup.cjs');

/**
 * When the bundle identifier doesn't match any registry prefix, but the
 * developer name was still inferred (from copyright string, alias, or
 * identifier guessing), look up the developer entry by NAME and merge
 * its companion-app / homepage / support URLs into the per-item registry
 * record. Without this, plugins from e.g. iZotope or Native Instruments
 * whose bundle IDs use an unusual prefix don't surface as "Managed by
 * companion" even though we know who made them.
 */
function enrichRegistryByDeveloperName(registryEntry, developer, forceReplace = false) {
  if (!developer || developer === 'Unknown') return registryEntry;
  const devEntry = getDeveloperEntry(developer);
  if (!devEntry) return registryEntry;
  const out = registryEntry ? { ...registryEntry } : { developer };
  // When forceReplace is true (caller knows the developer changed via
  // override and the previous registry came from the wrong vendor), we
  // overwrite vendor-derived fields instead of treating them as sticky.
  // Otherwise we only fill blanks — preserves user-customized values.
  if (forceReplace || !out.developer) out.developer = developer;
  if ((forceReplace || !out.companionApp) && devEntry.companionApp) out.companionApp = devEntry.companionApp;
  if ((forceReplace || !out.homepage) && devEntry.homepage) out.homepage = devEntry.homepage;
  if ((forceReplace || !out.supportUrl) && devEntry.supportUrl) out.supportUrl = devEntry.supportUrl;
  if ((forceReplace || !out.downloadsUrl) && devEntry.downloadsUrl) out.downloadsUrl = devEntry.downloadsUrl;
  return out;
}
const { computeSizesBatch } = require('./sizeUtil.cjs');
const { detectDuplicates } = require('./duplicates.cjs');

// A bundle registering this many AU components is a multi-plugin shell
// (Waves WaveShell registers hundreds), not a plugin with variants
// (FabFilter ships 2-3 components per bundle: effect + sidechain).
// Shells keep their on-disk bundle name instead of borrowing the first
// component's name.
const SHELL_COMPONENT_THRESHOLD = 5;

// A shell's components each name a real plugin ("Waves: CLA-2A Stereo").
// Kept per AU key so the project matcher can credit a project's use of a
// shell component to that plugin instead of to the shell itself.
function shellComponentNames(components) {
  const out = {};
  for (const c of components || []) {
    const key = buildAuKey(c.type, c.subtype, c.manufacturer);
    if (!key || !c.name) continue;
    const parts = String(c.name).split(':').map((x) => x.trim());
    out[key] = parts[parts.length - 1] || String(c.name);
  }
  return out;
}
const { detectArchitecturesBatch } = require('./archUtil.cjs');

const HOME = os.homedir();

// Format definitions: which directories to scan, which extensions to match.
const FORMATS = {
  VST3: {
    extensions: ['.vst3'],
    paths: [
      '/Library/Audio/Plug-Ins/VST3',
      `${HOME}/Library/Audio/Plug-Ins/VST3`,
    ],
  },
  AU: {
    extensions: ['.component'],
    paths: [
      '/Library/Audio/Plug-Ins/Components',
      `${HOME}/Library/Audio/Plug-Ins/Components`,
    ],
  },
  VST2: {
    extensions: ['.vst'],
    paths: [
      '/Library/Audio/Plug-Ins/VST',
      `${HOME}/Library/Audio/Plug-Ins/VST`,
    ],
  },
  AAX: {
    extensions: ['.aaxplugin'],
    paths: [
      '/Library/Application Support/Avid/Audio/Plug-Ins',
    ],
  },
  CLAP: {
    extensions: ['.clap'],
    paths: [
      '/Library/Audio/Plug-Ins/CLAP',
      `${HOME}/Library/Audio/Plug-Ins/CLAP`,
    ],
  },
  App: {
    extensions: ['.app'],
    paths: [
      '/Applications',
      `${HOME}/Applications`,
    ],
    // Don't recurse into Applications/Utilities subfolders too deep
    maxDepth: 2,
  },
  // Waves per-plugin inventory. Waves plugins load through WaveShell
  // (one opaque multi-plugin binary per format — the shells are scanned
  // as normal AU/VST3/AAX items above), but the actual per-plugin
  // payloads live as individually-named bundles in
  // /Applications/Waves/Plug-Ins V<gen>/ with REAL names, versions
  // (CFBundleShortVersionString like "16.0.23"), identifiers and per-
  // plugin sizes. Scanning those is the only way to show the user which
  // Waves plugins they actually own. dirFilter keeps the walk out of
  // WaveShells V* (would re-find shell WPAPI .bundles), Data/,
  // Applications V*/ and "Unused Plug-Ins V*" (deactivated by Waves
  // Central).
  Waves: {
    extensions: ['.bundle'],
    paths: ['/Applications/Waves'],
    maxDepth: 3,
    dirFilter: (name, depth) => (depth === 0 ? /^Plug-Ins V\d+$/i.test(name) : true),
  },
};

const KNOWN_EXT = new Set(['.vst3', '.component', '.vst', '.aaxplugin', '.clap', '.app']);

function hasKnownExt(name) {
  const ext = path.extname(name).toLowerCase();
  return KNOWN_EXT.has(ext);
}

async function safeStat(p) {
  try { return await fs.stat(p); } catch { return null; }
}

async function listDirSafe(p) {
  try { return await fs.readdir(p, { withFileTypes: true }); } catch { return []; }
}

/**
 * Walk a directory and yield all bundles whose extension is in `extensions`.
 * Supports limited recursion through non-bundle folders so that vendor-grouped
 * plugin folders (e.g. ".../VST3/FabFilter/FabFilter Pro-Q 3.vst3") are found.
 */
async function* walkBundles(rootDir, extensions, maxDepth = 4, currentDepth = 0, dirFilter = null) {
  if (!fsSync.existsSync(rootDir)) return;
  const entries = await listDirSafe(rootDir);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(rootDir, entry.name);
    const ext = path.extname(entry.name).toLowerCase();

    if (extensions.includes(ext)) {
      yield { path: fullPath, name: entry.name, ext };
      continue;
    }

    if (
      entry.isDirectory() && currentDepth < maxDepth && !hasKnownExt(entry.name) &&
      (!dirFilter || dirFilter(entry.name, currentDepth))
    ) {
      yield* walkBundles(fullPath, extensions, maxDepth, currentDepth + 1, dirFilter);
    }
  }
}

// Audio Units identify themselves by a 4-tuple of FourCC codes:
// (type, subtype, manufacturer). DAW projects (Logic, Ableton, FL)
// reference plugins by this tuple — but the field's plist
// representation varies: most bundles store each as a 4-char ASCII
// string ("aufx"), others store the same value as an unsigned int
// (0x61756678). Normalize either form to a 4-char string, then
// stitch the three pieces into a canonical "au:type:subtype:manu"
// key that's stable across project files.
function fourCCFromAny(v) {
  if (v == null) return '';
  if (typeof v === 'number') {
    return String.fromCharCode((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  }
  return String(v).trim();
}
function buildAuKey(type, subtype, manufacturer) {
  const t = fourCCFromAny(type);
  const s = fourCCFromAny(subtype);
  const m = fourCCFromAny(manufacturer);
  if (!t || !s || !m) return null;
  if (t.length !== 4 || s.length !== 4 || m.length !== 4) return null;
  return `au:${t}:${s}:${m}`;
}

/** Hash a path into a stable id. */
function makeId(fullPath) {
  // Cheap deterministic id from path. Plenty unique for a single user's library.
  let hash = 0;
  for (let i = 0; i < fullPath.length; i++) {
    hash = ((hash << 5) - hash) + fullPath.charCodeAt(i);
    hash |= 0;
  }
  return `${path.basename(fullPath)}-${(hash >>> 0).toString(36)}`;
}

async function scanFormat(format) {
  const def = FORMATS[format];
  const items = [];
  for (const root of def.paths) {
    for await (const found of walkBundles(root, def.extensions, def.maxDepth || 4, 0, def.dirFilter || null)) {
      try {
        const info = await readBundleInfo(found.path);
        if (!info) continue;

        // Waves payload bundles: the FILENAME is the product name
        // ("H-Delay.bundle"); the plist name embeds the version
        // ("H-Delay 16.0.23") which would break cross-item grouping.
        // The generation comes from the parent folder ("Plug-Ins V16")
        // and becomes part of duplicate-group identity — Waves
        // generations coexist by design (sessions pin to a shell
        // major), so V12/V13/V16 copies of one plugin must never
        // OLD-flag each other.
        let wavesGeneration = null;
        if (format === 'Waves') {
          info.name = found.name.replace(/\.[^.]+$/, '');
          const genMatch = found.path.match(/Plug-Ins (V\d+)/i);
          wavesGeneration = genMatch ? genMatch[1].toUpperCase() : null;
        }

        // Look up registry entry and categorize. Pass the metadata-derived
        // developer name too, so registry entries keyed by name (the
        // category-seed supplement) apply even when the bundle identifier
        // isn't covered by an identifierPrefix.
        const metaDeveloper = inferDeveloper({ bundleInfo: info, registryEntry: null });
        const registryEntry = lookupRegistry({
          identifier: info.identifier,
          pluginName: info.name,
          developerName: metaDeveloper,
        });

        const cat = categorize({ bundleInfo: info, format, registryEntry });
        const developer = inferDeveloper({ bundleInfo: info, registryEntry });

        // For AU plugins, prefer the AudioComponent name if it differs (often
        // more user-friendly than the bundle file name).
        let displayName = info.name;
        let auKeys = null;
        let auComponentNames = null;
        if (format === 'AU' && info.auComponents && info.auComponents.length > 0) {
          if (info.auComponents.length >= SHELL_COMPONENT_THRESHOLD) {
            // Multi-plugin shell (Waves WaveShell registers EVERY owned
            // plugin as a component of one bundle). Naming the bundle
            // after its first component made both shell generations
            // masquerade as "Abbey Road Chambers (m)" — colliding in
            // duplicate detection (false OLD across V15/V16) and hiding
            // that "Move to Trash" would nuke the whole shell. Use the
            // on-disk bundle name instead; it's what Finder shows and is
            // guaranteed distinct per shell generation.
            displayName = info.bundleName.replace(/\.[^.]+$/, '');
            auComponentNames = shellComponentNames(info.auComponents);
          } else {
          const auName = info.auComponents[0].name;
          if (auName) {
            // AU names are usually "Manufacturer: Plugin Name"
            const parts = auName.split(':').map((s) => s.trim());
            displayName = parts[parts.length - 1] || displayName;
          }
          }
          // Build a list of canonical "au:type:subtype:manufacturer" keys
          // (one per AudioComponent in the bundle — multi-component plugins
          // like FabFilter Pro-Q expose effect + sidechain variants under
          // one bundle). The project matcher uses these to resolve a
          // FourCC-style reference from a Logic project to this library
          // item.
          auKeys = info.auComponents
            .map((c) => buildAuKey(c.type, c.subtype, c.manufacturer))
            .filter(Boolean);
        }

        // Strip developer-name prefix when the plugin embeds it in its own
        // display name (e.g. Acon Digital AU bundles ship as
        // "Acon Digital Convolve" instead of just "Convolve"). Stripping
        // brings the AU name in line with its VST3/AAX counterparts so that
        // duplicate detection and registry lookups work correctly across
        // formats. We only strip when:
        //   • the developer is known (not "Unknown")
        //   • the remainder is non-empty after stripping
        //   • the match is case-insensitive (covers edge cases where bundle
        //     casing differs from the inferred developer string)
        if (developer && developer !== 'Unknown') {
          const prefix = developer.toLowerCase() + ' ';
          const lower = displayName.toLowerCase();
          if (lower.startsWith(prefix) && displayName.length > prefix.length) {
            displayName = displayName.slice(prefix.length).trimStart();
          }
        }

        items.push({
          id: makeId(found.path),
          name: displayName,
          bundleName: info.bundleName,
          format,
          wavesGeneration: wavesGeneration || undefined,
          path: found.path,
          identifier: info.identifier,
          auKeys,
          auComponentNames: auComponentNames || undefined,
          version: info.version,
          buildVersion: info.buildVersion,
          developer,
          category: cat.category,
          subcategory: cat.subcategory,
          categorySource: cat.source,
          copyright: info.copyright,
          minimumSystemVersion: info.minimumSystemVersion,
          // Executable name for the Mach-O arch check below.
          executable: info.executable,
          registry: enrichRegistryByDeveloperName(registryEntry, developer),
          // Sparkle: when a bundle declares its own appcast URL, capture
          // it so the update checker can hit it directly — no scraping,
          // no regex, just structured version data.
          sparkleFeedUrl: info.sparkleFeedUrl || null,
        });
      } catch (err) {
        // Don't let one bad bundle kill the scan.
        items.push({
          id: makeId(found.path),
          name: path.basename(found.path, path.extname(found.path)),
          bundleName: path.basename(found.path),
          format,
          path: found.path,
          version: null,
          developer: 'Unknown',
          category: 'Other',
          subcategory: 'Uncategorized',
          error: String(err && err.message || err),
        });
      }
    }
  }
  return items;
}

/**
 * Scan everything the user asked for.
 *
 * @param {object} options
 * @param {string[]} [options.formats] - subset of FORMATS keys to scan; defaults to all
 * @returns {Promise<{items: Array, summary: object, scannedAt: string}>}
 */
/**
 * Scan a single arbitrary folder (e.g. an external drive) for one format's
 * extensions. Mirrors the per-format scanFormat logic but takes a custom
 * root path. The 'fromCustomFolder' flag is attached so the UI can mark
 * these items as "from a custom location" if it wants to.
 */
async function scanCustomFolder(rootDir, format, extensions, maxDepth) {
  const items = [];
  for await (const found of walkBundles(rootDir, extensions, maxDepth)) {
    try {
      const info = await readBundleInfo(found.path);
      if (!info) continue;
      const metaDeveloper = inferDeveloper({ bundleInfo: info, registryEntry: null });
      const registryEntry = lookupRegistry({
        identifier: info.identifier,
        pluginName: info.name,
        developerName: metaDeveloper,
      });
      const cat = categorize({ bundleInfo: info, format, registryEntry });
      const developer = inferDeveloper({ bundleInfo: info, registryEntry });
      let displayName = info.name;
      let auKeys = null;
      let auComponentNames = null;
      if (format === 'AU' && info.auComponents && info.auComponents.length > 0) {
        if (info.auComponents.length >= SHELL_COMPONENT_THRESHOLD) {
          // Multi-plugin shell — see the comment on the main scan path.
          displayName = info.bundleName.replace(/\.[^.]+$/, '');
          auComponentNames = shellComponentNames(info.auComponents);
        } else {
        const auName = info.auComponents[0].name;
        if (auName) {
          const parts = auName.split(':').map((s) => s.trim());
          displayName = parts[parts.length - 1] || displayName;
        }
        }
        auKeys = info.auComponents
          .map((c) => buildAuKey(c.type, c.subtype, c.manufacturer))
          .filter(Boolean);
      }
      items.push({
        id: makeId(found.path),
        name: displayName,
        bundleName: info.bundleName,
        format,
        path: found.path,
        identifier: info.identifier,
        auKeys,
        auComponentNames: auComponentNames || undefined,
        version: info.version,
        buildVersion: info.buildVersion,
        developer,
        category: cat.category,
        subcategory: cat.subcategory,
        categorySource: cat.source,
        copyright: info.copyright,
        minimumSystemVersion: info.minimumSystemVersion,
        registry: registryEntry || null,
        sparkleFeedUrl: info.sparkleFeedUrl || null,
        fromCustomFolder: true,
      });
    } catch (err) {
      // Skip bad bundles silently in custom folders — user can rescan.
    }
  }
  return items;
}

// Compare two macOS version strings ("14.4.1" vs "13.0").
// Returns negative, zero, or positive (like compareFunction).
function compareOsVersions(a, b) {
  if (!a || !b) return 0;
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const av = pa[i] || 0, bv = pb[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

/** Add osCompat: { status, message } to each item.
 *
 * Three signals, in priority order:
 *   1. LSMinimumSystemVersion (a declared minimum macOS). If the user's
 *      macOS is older than this, the bundle WILL fail to load — definite
 *      'incompatible'.
 *   2. Mach-O architectures from `lipo -archs` on the executable. If the
 *      bundle has no architecture the current Mac can run (Apple Silicon
 *      can run arm64 natively and x86_64 through Rosetta; Intel can only
 *      run x86_64), that's also a definite 'incompatible'.
 *   2b. x86_64-only on Apple Silicon is its own status, 'rosetta' — NOT
 *      plain 'ok'. It loads today only through Rosetta 2 translation, and a
 *      natively-running arm64 host (Logic, Live) does not show it at all.
 *      Apple ships full Rosetta for the last time in macOS 27; macOS 28
 *      (2027) removes it, at which point these stop loading outright — so
 *      on macOS 28+ the same bundle is reported 'incompatible'.
 *   3. If both checks pass with positive evidence → 'ok'.
 *   4. If we only have one signal (e.g. arch is fine but no min declared,
 *      or min is fine but no arch readable) → 'ok'.
 *   5. If we have NEITHER signal (no min declared AND lipo failed to read
 *      architectures) → 'unknown'. Honest, not optimistic.
 *
 * `currentArch` is the Node arch slug ('arm64' or 'x64'). We translate
 * to Mach-O slugs internally ('arm64' / 'x86_64').
 */
function applyOsCompat(items, currentSystemVersion, currentArch) {
  if (!currentSystemVersion && !currentArch) return;
  const needArch = currentArch === 'arm64' ? 'arm64' : 'x86_64';
  for (const it of items) {
    const min = it.minimumSystemVersion;
    const archs = Array.isArray(it.architectures) ? it.architectures : null;

    // 1. Declared minimum macOS exceeds the user's macOS → definite no-load.
    if (min && currentSystemVersion && compareOsVersions(currentSystemVersion, min) < 0) {
      it.osCompat = {
        status: 'incompatible',
        message: `Requires macOS ${min}, you have ${currentSystemVersion}. Will not load.`,
        reason: 'min-os',
      };
      continue;
    }

    // 2. Architecture mismatch — definite no-load.
    if (archs && archs.length > 0) {
      const haveArm   = archs.includes('arm64');
      const haveX64   = archs.includes('x86_64');
      const havei386  = archs.includes('i386');
      const havePPC   = archs.includes('ppc') || archs.includes('ppc64');
      const dead      = (havei386 || havePPC) && !haveArm && !haveX64;
      if (dead) {
        it.osCompat = {
          status: 'incompatible',
          message: `Built for ${archs.join('/')} only — that architecture hasn't been supported on macOS in years.`,
          reason: 'arch-dead',
        };
        continue;
      }
      if (currentArch === 'arm64') {
        if (!haveArm && !haveX64) {
          it.osCompat = {
            status: 'incompatible',
            message: `Built for ${archs.join('/')} only — not compatible with Apple Silicon.`,
            reason: 'arch-mismatch',
          };
          continue;
        }
        if (!haveArm && haveX64) {
          // Intel-only on Apple Silicon. Two different answers depending on
          // whether this Mac still HAS Rosetta: macOS 27 is the last release
          // with full translation, macOS 28 drops it. Reporting these as
          // plain 'ok' hid the single most actionable compatibility fact a
          // producer has right now — 165 files across 106 products in one
          // 4,498-item library — because a natively-running arm64 host does
          // not merely run them slowly, it does not list them at all.
          const rosettaGone = currentSystemVersion
            && compareOsVersions(currentSystemVersion, '28.0') >= 0;
          it.osCompat = rosettaGone
            ? {
              status: 'incompatible',
              message: `Intel-only (x86_64). macOS ${currentSystemVersion} no longer includes Rosetta, so this will not load.`,
              reason: 'rosetta-removed',
            }
            : {
              status: 'rosetta',
              message: `Intel-only (x86_64). Runs today through Rosetta, but a natively-running Apple Silicon host won't list it — and macOS 28 removes Rosetta entirely.`,
              note: 'rosetta',
            };
          continue;
        }
      } else if (currentArch === 'x64') {
        if (!haveX64) {
          it.osCompat = {
            status: 'incompatible',
            message: `Built for ${archs.join('/')} only — not compatible with Intel Mac.`,
            reason: 'arch-mismatch',
          };
          continue;
        }
      }
    }

    // 3. We have at least one positive signal — record it.
    if (min) {
      it.osCompat = {
        status: 'ok',
        message: `Requires macOS ${min}+ — you have ${currentSystemVersion}. Architecture${archs ? ` (${archs.join('/')})` : ''} is compatible.`,
      };
      continue;
    }
    if (archs && archs.length > 0) {
      it.osCompat = {
        status: 'ok',
        message: `Architecture ${archs.join('/')} is compatible with your ${needArch} Mac. (No minimum macOS declared.)`,
      };
      continue;
    }

    // 4. Genuinely no signal — be honest.
    it.osCompat = {
      status: 'unknown',
      message: 'No minimum macOS declared and architecture could not be read. Compatibility uncertain.',
    };
  }
}

/** Demote an Intel-only item to 'rosetta-dupe' when a UNIVERSAL copy of the
 * same plugin is installed in another format.
 *
 * Measured on a 4,498-item library: of 115 products carrying an Intel-only
 * file, 51 already had a universal build of the same plugin — 39 of the
 * leftovers were VST2, a format Steinberg discontinued in 2018, plus 10 AAX
 * and 2 AU. Reaktor 6, Battery 4 and iZotope Vinyl are all universal in
 * VST3/AU/AAX with only the VST2 left on Intel. Counting those as "plugins
 * you will lose to the Rosetta cutoff" overstated the real figure by ~40%
 * and would have told users a maintained product was dying.
 *
 * Nothing is lost when these stop loading, so they are not a compatibility
 * warning — they are dead weight the user can delete today.
 *
 * Plugin formats and apps are compared SEPARATELY: a universal standalone
 * app does not rescue an Intel-only plugin (you cannot load an .app in a
 * DAW), and vice versa.
 */
function markRosettaLeftovers(items) {
  const kindOf = (it) => (it.format === 'App' ? 'app' : 'plugin');
  const universal = new Set();
  for (const it of items) {
    const archs = Array.isArray(it.architectures) ? it.architectures : [];
    if (archs.includes('arm64') || archs.includes('arm64e')) {
      universal.add(`${kindOf(it)}|${(it.developer || '').toLowerCase()}|${(it.name || '').toLowerCase()}`);
    }
  }
  for (const it of items) {
    if (!it.osCompat || it.osCompat.status !== 'rosetta') continue;
    const key = `${kindOf(it)}|${(it.developer || '').toLowerCase()}|${(it.name || '').toLowerCase()}`;
    if (!universal.has(key)) continue;
    it.osCompat = {
      status: 'rosetta-dupe',
      message: `Intel-only ${it.format} build, but you also have a native copy of this plugin in another format. Nothing is lost when Rosetta goes — this file is already doing no work.`,
      note: 'rosetta-leftover',
    };
  }
}

async function scanLibrary(options = {}) {
  // Always reload the registry from disk at the start of a scan. This way
  // edits to developerRegistry.json (or the lookup .cjs files) take effect
  // without requiring a full Electron main-process restart — useful for
  // both ongoing development and users who hand-edit the registry JSON.
  invalidateRegistryCache();

  const formats = options.formats && options.formats.length
    ? options.formats
    : Object.keys(FORMATS);
  const includeSizes = options.includeSizes !== false;
  const includeArchs = options.includeArchs !== false;
  const systemVersion = options.systemVersion || null;
  const systemArch = options.systemArch || null;
  const customFolders = Array.isArray(options.customFolders) ? options.customFolders : [];
  // Caller can pass an onProgress({ phase, current, total, message }) hook.
  // Optional — silently no-ops if missing.
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  const totalPhases = formats.length + (customFolders.length > 0 ? 1 : 0) + (includeSizes ? 1 : 0) + (includeArchs ? 1 : 0) + 2;
  let phaseIndex = 0;
  const tick = (message) => onProgress({ phase: 'scan', current: ++phaseIndex, total: totalPhases, message });

  const all = [];
  for (const fmt of formats) {
    if (!FORMATS[fmt]) continue;
    tick(`Scanning ${fmt}…`);
    const items = await scanFormat(fmt);
    all.push(...items);
  }

  // Custom folders: scan each one for every requested format. Plugins on
  // an external drive or in a non-default location land here.
  if (customFolders.length > 0) tick(`Scanning custom folders…`);
  for (const folder of customFolders) {
    if (!folder || !fsSync.existsSync(folder)) continue;
    for (const fmt of formats) {
      if (!FORMATS[fmt]) continue;
      const def = FORMATS[fmt];
      const items = await scanCustomFolder(folder, fmt, def.extensions, def.maxDepth || 4);
      all.push(...items);
    }
  }
  // Dedupe (custom folder may overlap with a default path). Identity is
  // the RESOLVED path, not the raw one: installers sometimes drop a
  // symlink alongside the real bundle (OpenVPN ships an alias to
  // "OpenVPN Connect/OpenVPN Connect.app"), and reading through the
  // link yields a second identical item that then gets flagged as a
  // duplicate of itself. Resolving realpaths collapses those. When both
  // the symlink and the real bundle were scanned, keep the real one —
  // its path is what Show in Finder should reveal. A symlink whose
  // target lives OUTSIDE the scan roots still survives as the sole
  // representative of that install (users symlink plugins from external
  // drives into the plugin folders; those must not disappear).
  const byReal = new Map();
  for (const it of all) {
    let real = it.path;
    try { real = fsSync.realpathSync(it.path); } catch { /* unresolvable — keep raw */ }
    const prev = byReal.get(real);
    if (!prev) {
      byReal.set(real, it);
    } else if (prev.path !== real && it.path === real) {
      byReal.set(real, it); // real copy replaces its symlink stand-in
    }
  }
  all.length = 0;
  all.push(...byReal.values());

  // Fix generic app names. Some vendors ship one wrapper app per
  // product but give ALL of them the same plist name — Waves'
  // standalone plugins ("Bass Slapper.app", "CODEX.app", …) each
  // identify as "AudioPluginHost" in their Info.plist, so the library
  // showed a wall of identical "AudioPluginHost" cards that then
  // cross-flagged as duplicates/OLD. When 2+ App items share a plist
  // name but sit in differently-named .app files, the FILENAME is the
  // real identity — rename to it. Apps sharing the same filename
  // (a true copy in two locations) are left alone so genuine duplicate
  // detection still works. App format only: plugin formats must keep
  // plist/component naming for cross-format family grouping.
  fixGenericAppNames(all);

  // Compute size-on-disk for every item (in parallel, capped concurrency).
  if (includeSizes) {
    tick(`Measuring sizes (${all.length} items)…`);
    const paths = all.map((it) => it.path);
    const sizes = await computeSizesBatch(paths, 8);
    for (const it of all) it.sizeBytes = sizes.get(it.path) ?? null;
  }

  // Detect Mach-O architectures via `lipo -archs`. Without this we can't
  // honestly tell whether a bundle will load — that's the whole point of
  // re-doing the OS-compat check.
  if (includeArchs) {
    tick(`Checking compatibility (${all.length} items)…`);
    const archInputs = all.map((it) => ({ bundlePath: it.path, executable: it.executable }));
    const archMap = await detectArchitecturesBatch(archInputs, 8);
    for (const it of all) {
      const archs = archMap.get(it.path);
      it.architectures = Array.isArray(archs) ? archs : null;
    }
  }

  tick(`Categorizing across formats…`);
  unifyCrossFormatCategories(all);
  unifyCrossFormatDevelopers(all);
  unifyCaseOnlyDevelopers(all);
  propagateByName(all);
  // After every developer-name unification pass has run, re-enrich each
  // item's registry record using the FINAL developer name. Without this,
  // an item that started with a misattributed developer (e.g. "Massive"
  // or "Native-instruments" from an identifier-guess) and was later
  // corrected to "Native Instruments" would never get its companion-app
  // entry attached.
  enrichAllRegistryByDeveloperName(all);
  applyOsCompat(all, systemVersion, systemArch);
  // Must run AFTER applyOsCompat (it reads osCompat.status) and after the
  // developer-unification passes, so siblings of one product actually share
  // a developer name to group on.
  markRosettaLeftovers(all);

  tick(`Detecting duplicates…`);

  // Detect duplicates / superseded versions.
  const dupMap = detectDuplicates(all);
  for (const it of all) {
    const d = dupMap.get(it.id);
    if (d) it.duplicate = d;
  }

  // Flag WaveShell binaries that no installed (or Central-deactivated)
  // Waves payload declares a dependency on — sets `wavesShellOrphaned`.
  // Reads Waves' own manifest.yaml dependency maps; fails closed (flags
  // nothing) if no manifests can be parsed.
  await flagOrphanWaveShells(all);

  // Waves plugins aren't installed as per-format files — one payload bundle
  // is loaded by shared WaveShells that provide every format at once. So
  // instead of a synthetic "Waves" format, stamp each Waves item with the
  // REAL formats its installed shells provide (detected from the scanned
  // WaveShell items). `format` stays 'Waves' internally (dedup/grouping key);
  // `formats` drives display, filtering, and the per-format counts below.
  attachWavesFormats(all);

  // Build summary counts.
  const byFormat = {};
  const byCategory = {};
  const byDeveloper = {};
  let totalBytes = 0;
  let duplicateBytes = 0;
  let supersededBytes = 0;
  let duplicateCount = 0;
  let supersededCount = 0;
  for (const item of all) {
    // Multi-format (Waves) items count under EACH real format they provide;
    // everything else counts under its single format. No 'Waves' bucket.
    const fmts = (item.formats && item.formats.length) ? item.formats : [item.format];
    for (const f of fmts) byFormat[f] = (byFormat[f] || 0) + 1;
    byCategory[item.category] = (byCategory[item.category] || 0) + 1;
    byDeveloper[item.developer] = (byDeveloper[item.developer] || 0) + 1;
    if (item.sizeBytes) totalBytes += item.sizeBytes;
    if (item.duplicate && item.duplicate.status === 'duplicate') {
      duplicateCount++;
      duplicateBytes += item.sizeBytes || 0;
    } else if (item.duplicate && item.duplicate.status === 'superseded') {
      supersededCount++;
      supersededBytes += item.sizeBytes || 0;
    }
  }

  let incompatibleCount = 0;
  for (const it of all) {
    if (it.osCompat && it.osCompat.status === 'incompatible') incompatibleCount++;
  }

  return {
    items: all,
    summary: {
      total: all.length,
      byFormat,
      byCategory,
      byDeveloper,
      totalBytes,
      duplicateCount,
      supersededCount,
      duplicateBytes,
      supersededBytes,
      incompatibleCount,
    },
    systemVersion,
    scannedAt: new Date().toISOString(),
  };
}

/**
 * Score a category classification by how trustworthy / specific it is.
 * Higher is better. Used to pick the canonical category across formats.
 *
 *   registry override               → 100  (someone explicitly mapped it)
 *   AU type for instruments (aumu)  → 80   (very specific)
 *   AU type for MIDI processor      → 75   (very specific)
 *   Name heuristic with subcategory → 60   (e.g. "Flanger" → Modulation)
 *   AU type aufx (generic effect)   → 50   (correct but coarse)
 *   AU type aumf (music effect)     → 30   (often misleading — many audio
 *                                          effects claim aumf so they can
 *                                          receive MIDI control. We don't
 *                                          want that to win against a name-
 *                                          based "Modulation" classification.)
 *   fallback / unknown              → 0
 */
function scoreCategory(item) {
  const src = item.categorySource;
  const sub = item.subcategory;
  if (src === 'registry') return 100;
  if (src === 'au-type') {
    if (item.category === 'Instrument') return 80;
    if (item.category === 'MIDI') return 75;
    // Generic Effect with no specific subcategory — the name heuristic
    // should be allowed to win over this with a real subcategory.
    if (item.category === 'Effect' && !sub) return 40;
    return 50;
  }
  if (src === 'name-heuristic') {
    // A name match with a real, specific subcategory is high-confidence.
    // MIDI without a subcategory still beats a generic Effect.
    if (sub && sub !== 'Uncategorized') return 60;
    if (item.category === 'MIDI') return 55;
    return 35;
  }
  return 0;
}

function unifyCrossFormatCategories(items) {
  // Group by identifier when present, otherwise by lowercased developer+name.
  const groups = new Map();
  for (const it of items) {
    const key = (it.identifier || `${it.developer || 'unknown'}|${it.name || ''}`).toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }

  for (const [, members] of groups) {
    if (members.length < 2) continue;
    let best = null;
    for (const m of members) {
      const s = scoreCategory(m);
      if (!best || s > best.score) best = { item: m, score: s };
    }
    if (!best) continue;

    // Track every distinct category across the group so the detail panel can
    // show "also classified as: …".
    const seen = new Set();
    const candidates = [];
    for (const m of members) {
      const k = `${m.category}/${m.subcategory}`;
      if (seen.has(k)) continue;
      seen.add(k);
      candidates.push({
        category: m.category,
        subcategory: m.subcategory,
        source: m.categorySource,
        sourceFormat: m.format,
      });
    }

    for (const m of members) {
      m.categoryCandidates = candidates;
      if (m === best.item) continue;
      m.category = best.item.category;
      m.subcategory = best.item.subcategory;
      m.categorySource = `${best.item.categorySource}+cross-format`;
    }
  }
}

/**
 * Cross-format developer-name consistency.
 *
 * The Absynth-style bug: VST3 and AU bundles for the same plugin sometimes
 * carry different copyrights (or no copyright at all in the AU), yielding
 * different developer names from the same product. We group by identifier
 * and pick the best name to apply to all members.
 *
 * Priority for picking the canonical name:
 *   1. A name that matches the registry exactly (developer key in
 *      developerRegistry.json) — that means our identifier-prefix lookup
 *      hit and we KNOW it's right.
 *   2. The longest name (more specific is usually correct, e.g. "Native
 *      Instruments" beats "NI" or "Apple" beats a single-letter parse).
 *   3. The first name encountered.
 */
function unifyCrossFormatDevelopers(items) {
  const { loadRegistry } = require('./registryLookup.cjs');
  const reg = loadRegistry();
  const knownDevelopers = new Set([
    ...Object.keys(reg.developers || {}),
    ...Object.keys(reg.appPublishers || {}),
  ]);

  // Group by identifier when present. Items without an identifier can't be
  // safely unified with anything else.
  const groups = new Map();
  for (const it of items) {
    const id = (it.identifier || '').toLowerCase();
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(it);
  }

  for (const members of groups.values()) {
    if (members.length < 2) continue;
    // Score every member's developer name.
    let best = null;
    for (const m of members) {
      const dev = m.developer || '';
      if (!dev || dev === 'Unknown') continue;
      let score = 0;
      if (knownDevelopers.has(dev)) score = 1000;        // registry-known wins outright
      score += dev.length;                                 // longer = more specific tie-break
      if (!best || score > best.score) best = { score, name: dev };
    }
    if (!best) continue;
    for (const m of members) {
      if (m.developer !== best.name) {
        m.developer = best.name;
        m.developerSource = 'cross-format';
      }
    }
  }
}

/**
 * Collapse developer names that differ only in case ("Ujam" vs "UJAM"),
 * picking a single canonical form to apply across every member.
 *
 * Scoring:
 *   - Most common variant wins (count × 10).
 *   - All-uppercase is penalized (people don't usually want "UJAM" as the
 *     display form), as is all-lowercase.
 *   - Ties broken by first encountered.
 *
 * Runs after unifyCrossFormatDevelopers so registry-canonical names are
 * already applied where the bundle identifier is known. This step picks
 * up free-text developer names from copyright strings that the registry
 * didn't recognize.
 */
function unifyCaseOnlyDevelopers(items) {
  const variantsByLower = new Map();
  for (const it of items) {
    const dev = it.developer;
    if (!dev || dev === 'Unknown') continue;
    const key = dev.toLowerCase();
    if (!variantsByLower.has(key)) variantsByLower.set(key, new Map());
    const m = variantsByLower.get(key);
    m.set(dev, (m.get(dev) || 0) + 1);
  }
  const canonicalByLower = new Map();
  for (const [lower, variants] of variantsByLower) {
    if (variants.size <= 1) continue;            // already consistent
    let best = null;
    for (const [name, count] of variants) {
      let score = count * 10;
      if (name === name.toUpperCase()) score -= 5;
      if (name === name.toLowerCase()) score -= 4;
      if (!best || score > best.score) best = { name, score };
    }
    canonicalByLower.set(lower, best.name);
  }
  for (const it of items) {
    const dev = it.developer;
    if (!dev) continue;
    const canon = canonicalByLower.get(dev.toLowerCase());
    if (canon && canon !== dev) {
      it.developer = canon;
      it.developerSource = (it.developerSource || 'inferred') + '+case-fold';
    }
  }
}

/**
 * Cross-format propagation by EXACT plugin name.
 *
 * The other unify* passes group by CFBundleIdentifier, which is the right
 * thing 90% of the time. But sometimes the same product ships with
 * different identifiers per format — Native Instruments Battery 4 is the
 * classic case (the App, VST3, and VST2 bundles all carry different
 * identifiers). When that happens, identifier-based grouping leaves the
 * VST3/VST2 entries with developer='Unknown' and category='Undefined'
 * even though the App entry has the right info.
 *
 * This pass groups every item by lowercased name and, for each group,
 * picks a "donor" with a known developer / non-Undefined category, then
 * copies those values to recipients whose corresponding field is still
 * Unknown / Undefined. Conservative — never overwrites an already-known
 * developer with a different one.
 */
function propagateByName(items) {
  const groups = new Map();
  for (const it of items) {
    const key = (it.name || '').toLowerCase().trim();
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;

    let donorDev = null;
    let donorCat = null;
    for (const it of group) {
      if (!donorDev && it.developer && it.developer !== 'Unknown') {
        donorDev = it.developer;
      }
      if (it.category && it.category !== 'Undefined' && it.category !== 'Other') {
        // Prefer a PLUGIN category donor over an app's 'Application' —
        // if the group holds both Granite.app and Granite.component
        // (Synth), the Synth should win as donor for the VST3/VST2.
        if (!donorCat || (donorCat.category === 'Application' && it.category !== 'Application')) {
          donorCat = { category: it.category, subcategory: it.subcategory };
        }
      }
    }
    if (!donorDev && !donorCat) continue;

    for (const it of group) {
      if (donorDev && (!it.developer || it.developer === 'Unknown')) {
        it.developer = donorDev;
        it.developerSource = (it.developerSource || 'inferred') + '+propagated-by-name';
      }
      if (donorCat && (it.category === 'Undefined' || it.category === 'Other' || !it.category)) {
        // NEVER propagate 'Application' onto a plugin-format item. The
        // donor here is a standalone .app sharing the product's name
        // (New Sonic Arts Freestyle/Vice case: Freestyle.app donated
        // "Application" to the Freestyle VST3/VST2). A plugin whose
        // category we can't determine should stay Undefined — honest —
        // rather than claim to be an application. Apps themselves are
        // always categorized by categorize()'s format === 'App' branch,
        // so they never need donation in the other direction.
        if (donorCat.category === 'Application' && it.format !== 'App') continue;
        it.category = donorCat.category;
        it.subcategory = donorCat.subcategory;
        it.categorySource = (it.categorySource || 'fallback') + '+propagated-by-name';
      }
    }
  }
}

/**
 * Orphan WaveShell detection. Every Waves payload bundle ships a
 * Contents/manifest.yaml whose `depends:` list NAMES the exact shell
 * versions it loads through (e.g. "WaveShell1_VST3_V16_0_IID",
 * "WaveShell1_AAX_16_0_IID"). Aggregating those across every payload —
 * including the "Unused Plug-Ins V*" folders, since Waves Central can
 * reactivate those without reinstalling — gives ground truth for which
 * shells are still needed. Any scanned WaveShell whose
 * (number, format, major.minor) appears in NO manifest is dead weight.
 *
 * Deliberately fail-closed: if zero manifests parse (nonstandard install
 * root, format change in a future Waves version), nothing gets flagged.
 * ARA shell variants are considered required whenever their base
 * version is required (payload manifests don't declare ARA separately).
 */
const MANIFEST_DEP_RE = /WaveShell(\d+)_((?:WPAPI_\d+)|VST3|VST|AU|AAX)_V?(\d+)_(\d+)/g;
const SHELL_FILE_RE = /^WaveShell(\d+)-(VST3|VST|AU|AAX)(-ARA)?\s+(\d+)\.(\d+)/i;

async function collectRequiredWaveShells(items) {
  const required = new Set();
  let manifestsParsed = 0;

  const readManifest = async (bundlePath) => {
    try {
      const text = await fs.readFile(path.join(bundlePath, 'Contents', 'manifest.yaml'), 'utf8');
      let matched = false;
      for (const m of text.matchAll(MANIFEST_DEP_RE)) {
        required.add(`${m[1]}|${m[2].toUpperCase()}|${m[3]}.${m[4]}`);
        matched = true;
      }
      if (matched) manifestsParsed += 1;
    } catch { /* no manifest — contributes nothing */ }
  };

  // Active payloads (already scanned as 'Waves' items).
  const wavesItems = items.filter((it) => it.format === 'Waves');
  for (const it of wavesItems) await readManifest(it.path);

  // Deactivated payloads in "Unused Plug-Ins V*" — not library items,
  // but their shell requirements still count (one click in Central
  // brings them back).
  const roots = new Set();
  for (const it of wavesItems) {
    const m = it.path.match(/^(.*)\/Plug-Ins V\d+\//i);
    if (m) roots.add(m[1]);
  }
  if (roots.size === 0 && FORMATS.Waves) roots.add(FORMATS.Waves.paths[0]);
  for (const root of roots) {
    try {
      const entries = await listDirSafe(root);
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^Unused Plug-Ins V\d+$/i.test(entry.name)) continue;
        const unusedDir = path.join(root, entry.name);
        const bundles = await listDirSafe(unusedDir);
        for (const b of bundles) {
          if (b.isDirectory() && b.name.toLowerCase().endsWith('.bundle')) {
            await readManifest(path.join(unusedDir, b.name));
          }
        }
      }
    } catch { /* root unreadable — skip */ }
  }

  return { required, manifestsParsed };
}

async function flagOrphanWaveShells(items) {
  const { required, manifestsParsed } = await collectRequiredWaveShells(items);
  // Fail closed: no parsed manifests → no claims about anything.
  if (manifestsParsed === 0 || required.size === 0) return;
  for (const it of items) {
    const m = String(it.bundleName || '').match(SHELL_FILE_RE);
    if (!m) continue;
    const key = `${m[1]}|${m[2].toUpperCase()}|${m[4]}.${m[5]}`;
    // ARA variants ride on their base shell's requirement.
    if (!required.has(key)) {
      it.wavesShellOrphaned = true;
    }
  }
}

/**
 * Stamp each 'Waves'-format payload item with the REAL plugin formats it's
 * available in, detected from the installed WaveShell items already in the
 * scan. A Waves plugin isn't a per-format file — one payload bundle is
 * loaded by shared shells (WaveShell1-VST3 / -AU / -AAX), so a Waves plugin
 * is available in whichever formats the user installed shells for. We reflect
 * that instead of inventing a "Waves" format. Leaves `item.format` as 'Waves'
 * (still the dedup/grouping key); sets `item.formats` = ['VST3','AU',...] for
 * display / filtering / counts. Falls back to the common Mac set if — oddly —
 * no shells were scanned, so Waves cards never end up with an empty format.
 */
const WAVESHELL_FMT_RE = /^WaveShell\d+-(VST3|VST|AU|AAX)(?:-ARA)?\b/i;
function attachWavesFormats(items) {
  const shellFormats = new Set();
  for (const it of items) {
    const m = String(it.bundleName || '').match(WAVESHELL_FMT_RE);
    if (m) {
      let f = m[1].toUpperCase();
      if (f === 'VST') f = 'VST2';   // WaveShell1-VST is the VST2 shell
      shellFormats.add(f);
    }
  }
  // Preserve a stable, sensible display order.
  const ORDER = ['VST3', 'AU', 'VST2', 'AAX'];
  let formats = ORDER.filter((f) => shellFormats.has(f));
  if (formats.length === 0) formats = ['VST3', 'AU', 'AAX'];   // fail-safe
  for (const it of items) {
    if (it.format === 'Waves') it.formats = formats.slice();
  }
}

/**
 * See the call site in scanLibrary: rename App items to their on-disk
 * filename when 2+ apps share one plist name across different files
 * (Waves "AudioPluginHost" wrapper-app case).
 */
function fixGenericAppNames(items) {
  const appsByName = new Map();
  for (const it of items) {
    if (it.format !== 'App' || !it.name) continue;
    const key = it.name.toLowerCase().trim();
    if (!appsByName.has(key)) appsByName.set(key, []);
    appsByName.get(key).push(it);
  }
  for (const group of appsByName.values()) {
    if (group.length < 2) continue;
    const stems = new Set(group.map((it) => String(it.bundleName || '').replace(/\.app$/i, '').toLowerCase()));
    if (stems.size < 2) continue; // same filename everywhere → genuine copies of one app
    for (const it of group) {
      const stem = String(it.bundleName || '').replace(/\.app$/i, '');
      if (stem && stem.toLowerCase() !== it.name.toLowerCase()) {
        it.name = stem;
        it.nameFromFilename = true;
      }
    }
  }
  // An app whose plist name shares nothing with the name it carries in
  // Finder is wearing an internal codename: Claude Duet.app identifies as
  // "Aibo", OpenVPN's "Uninstall OpenVPN Connect.app" as "Uninstaller".
  // The filename is what the user knows it by. Only when the filename is
  // a real multi-word name, so a compressed one ("AdobeGCClient") never
  // replaces a readable plist name.
  const words = (s) => new Set((String(s).toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1));
  const compact = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const it of items) {
    if (it.format !== 'App' || !it.name || it.nameFromFilename) continue;
    const stem = String(it.bundleName || '').replace(/\.app$/i, '').trim();
    if (!stem || !/\s/.test(stem)) continue;
    const a = compact(it.name), b = compact(stem);
    if (!a || !b || a.includes(b) || b.includes(a)) continue;
    const wn = words(it.name), ws = words(stem);
    if ([...wn].some((w) => ws.has(w))) continue;
    it.plistName = it.name;
    it.name = stem;
    it.nameFromFilename = true;
  }
}

/**
 * Final pass: for every item, re-apply the alias map to normalize the
 * developer name to its canonical form, then re-enrich the registry
 * record with companion-app / homepage / support URLs based on that
 * final name.
 *
 * Why two passes are needed: the per-item `inferDeveloper` call inside
 * scanFormat applies aliases, but only to the COPYRIGHT-derived guess.
 * If `findDeveloperByIdentifier` matched a prefix, the developer name
 * comes back without going through aliases — and later unification
 * passes may further mutate the name. This is the safety net.
 */
function enrichAllRegistryByDeveloperName(items) {
  const { applyDeveloperAlias, loadRegistry, findDeveloperByIdentifier, isNotCheckableName } = require('./registryLookup.cjs');
  // Build a name-keyed override map once. developerByName lets the
  // registry force-reattribute a plugin based on its name regardless
  // of the bundle ID. Useful when a vendor distributes plugins under
  // a different brand's namespace (e.g. Splice's Astra ships with
  // Brainworx bundle IDs, so identifier-based attribution would land
  // it under Plugin Alliance).
  const reg = loadRegistry();
  const byNameMap = (reg && reg.developerByName) || {};
  const nameKeys = Object.keys(byNameMap).filter((k) => k && k !== '_comment');
  // Build two parallel maps so we can match both "Splice Bridge" and
  // "SpliceBridge" against the same registry entry. The normalized
  // form strips everything that isn't a letter or digit.
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const lcMap = {};
  const normMap = {};
  for (const k of nameKeys) {
    if (!k || k === '_comment') continue;
    lcMap[k.toLowerCase()] = byNameMap[k];
    normMap[norm(k)] = byNameMap[k];
  }

  for (const it of items) {
    // Name-based override wins over whatever identifier said.
    let overrodeByName = false;
    const lowerName = String(it.name || '').toLowerCase();
    const normName = norm(it.name);
    if (lowerName) {
      // Strict match first (whole plugin name keyed in map).
      let forced = lcMap[lowerName] || normMap[normName];
      // Fallback: prefix match — "Astra" matches "Astra 2" etc.
      if (!forced) {
        for (const k of nameKeys) {
          const lcK = k.toLowerCase();
          const nK = norm(k);
          if (
            lowerName === lcK ||
            lowerName.startsWith(lcK + ' ') ||
            lowerName.startsWith(lcK + '-') ||
            normName === nK ||
            normName.startsWith(nK)
          ) {
            forced = byNameMap[k];
            break;
          }
        }
      }
      if (forced && typeof forced === 'string' && forced !== it.developer) {
        console.log(`[enrich] name-override: "${it.name}" (${it.format}) ${it.developer} → ${forced}`);
        it.developer = forced;
        it.developerSource = (it.developerSource || 'inferred') + '+name-override';
        overrodeByName = true;
      }
    }
    // Skip alias remapping when name-override fired — the override is
    // authoritative and the alias table uses substring matching, which
    // can clobber the override (e.g. "spl" → Plugin Alliance matches
    // "Splice" as a substring and undoes the override).
    if (!overrodeByName && it.developer && it.developer !== 'Unknown') {
      const aliased = applyDeveloperAlias(it.developer);
      if (aliased && aliased !== it.developer) {
        it.developer = aliased;
      }
    }
    // §6d puts identifierPrefix ABOVE raw plist metadata, but the final
    // it.developer came from inferDeveloper(), which reads the bundle's own
    // vendor/copyright strings. A vendor shipping inside another's namespace
    // — Splice's Astra/Beatmaker/Bridge carry Brainworx metadata — therefore
    // kept the WRONG name unless developerByName happened to list it by name,
    // which is why "Bridge" stayed under Plugin Alliance while "Splice Bridge"
    // was corrected. Honor the documented order: a bundle identifier that
    // resolves to a registered developer beats a metadata string.
    // Measured on Josh's 4498-item library before shipping: exactly 17 items
    // change, ALL "Plugin Alliance" -> "Splice"; nothing else in the library
    // disagrees. Name-override still wins (it is checked first), and user
    // overrides win later in the renderer.
    if (!overrodeByName && it.identifier) {
      const byId = findDeveloperByIdentifier(it.identifier);
      if (byId && byId !== it.developer) {
        it.developer = byId;
        it.developerSource = (it.developerSource || 'inferred') + '+identifier';
      }
    }

    // When name-override fired we also force-replace registry fields
    // (companion app, homepage, etc.) so they don't stay pointing at
    // the wrong vendor.
    it.registry = enrichRegistryByDeveloperName(it.registry, it.developer, overrodeByName);

    // Backfill CATEGORY from the product registry using the FINAL developer
    // name. The scan-time registry lookup ran with the raw inferred
    // developer (before unification/name-override/cross-format propagation),
    // so a plugin whose developer was only corrected afterward — or resolved
    // on one format but not another — can still be missing its category even
    // though a matching registry productMatcher exists (e.g. NI "Guitar Rig
    // 7", NSA "Freestyle AU"). Only fills blanks; never overrides an existing
    // category or a user override.
    const uncat = U_CAT(it.category) || ((it.category === 'Effect' || it.category === 'Instrument') && U_CAT(it.subcategory));
    if (uncat && it.developer && it.developer !== 'Unknown') {
      const pe = findProductEntry(it.developer, it.name);
      if (pe && pe.category) {
        it.category = pe.category;
        it.subcategory = (pe.subcategory && String(pe.subcategory).trim()) ? pe.subcategory : null;
        it.categorySource = (it.categorySource ? it.categorySource + '+' : '') + 'registry-name-backfill';
      }
    }

    // Backfill the UPDATE SOURCE for exactly the same reason, which until
    // now only categories were rescued from. The scan-time lookup ran with
    // the RAW inferred developer and the pre-rename plugin name, so an item
    // can end up with no updateUrl even though the registry already holds a
    // productMatcher for its FINAL developer + name. Measured against Josh's
    // 4498-item library on 2026-10-20: 55 items / 30 products across Blue
    // Cat Audio (its AU variants), Xfer, TAL, Cableguys, Initial Audio,
    // Newfangled, New Sonic Arts, AIR and W. A. Production.
    //
    // Fills blanks ONLY — it never replaces a source the lookup already
    // found. User-added sources merge later in the renderer and are
    // untouched. Developer-level sources need no backfill: lookupRegistry
    // applies those from the identifier at scan time.
    const reg0 = it.registry || {};
    if (!reg0.updateUrl && it.developer && it.developer !== 'Unknown') {
      const pe = findProductEntry(it.developer, it.name);
      if (pe && pe.updateUrl) {
        it.registry = {
          ...reg0,
          updateUrl: pe.updateUrl,
          versionRegex: pe.versionRegex || '',
          ...(pe.downloadUrl ? { downloadUrl: pe.downloadUrl } : {}),
          matchedProduct: reg0.matchedProduct || pe.matchedKey,
          sourceBackfilled: true,
        };
      }
    }

    // Stamp "this is not an updatable product" onto the ITEM, not just the
    // registry entry, so the renderer can act on it without waiting for an
    // update check to have run — it drives hiding, and a freshly scanned
    // library has no update results yet. Covers both routes: the product
    // matcher's own flag and the registry's global name list (which is the
    // only one that can reach the identifier-less artifacts).
    it.notCheckable = Boolean((it.registry || {}).notCheckable || isNotCheckableName(it.name));
  }
}

// Uncategorized test used by the post-unification category backfill.
function U_CAT(v) { return !v || v === 'Undefined' || v === 'Unknown'; }

module.exports = { scanLibrary, FORMATS, unifyCrossFormatCategories, unifyCrossFormatDevelopers, unifyCaseOnlyDevelopers, propagateByName, enrichAllRegistryByDeveloperName };
