// Update checker.
//
// For each scanned plugin, look up its registry entry and try to fetch the
// latest version from `updateUrl`, applying `versionRegex`. Results are
// merged and returned to the renderer.
//
// Notes & caveats:
//   - Web pages change. The shipped registry has a best-effort regex for each
//     known product; if a developer redesigns their site the regex may stop
//     matching. Failures are reported per-item so the UI can show "couldn't
//     check" without breaking the whole batch.
//   - We dedupe by updateUrl so we don't hit the same page once per plugin.
//   - Concurrency is capped to be polite to developer sites.

const semver = require('semver');
const { checkSparkleFeed } = require('./sparkle.cjs');
const { stripHtml } = require('./discoverUpdateSource.cjs');
const { isNotCheckableName } = require('./registryLookup.cjs');

const FETCH_TIMEOUT_MS = 8000;
const MAX_CONCURRENT = 6;
// HTTP fetch goes through Electron's net.request (Chromium's HTTP
// stack — same as a real browser tab) when available. Falls back to
// global fetch() for tests. See httpFetch.cjs.
const { httpGet, UA } = require('./httpFetch.cjs');
// Browser-rendered fallback for pages a plain fetch cannot read: bot
// challenges (Cloudflare) and JS-built pages. Opt-in per source via
// `render: true`, plus a one-shot automatic retry when a fetched page
// looks blocked or empty. See renderFetch.cjs for the rules.
const { renderText, looksBlockedOrEmpty, isAvailable: renderAvailable } = require('./renderFetch.cjs');
const homebrew = require('./homebrewIndex.cjs');

async function fetchOnce(url) {
  return httpGet(url, { timeoutMs: FETCH_TIMEOUT_MS, redirect: 'follow' });
}

// Some WordPress sites (e.g. aom-factory.jp) hard-404 a bare URL but serve
// the page at the same path + "/". Retry with a trailing slash before
// giving up so saved sources keep working without manual cleanup. Skipped
// when the URL already ends in "/" or has a query string / fragment.
async function fetchText(url) {
  let res = await fetchOnce(url);
  const eligibleForSlashRetry = res.status === 404
    && !url.endsWith('/')
    && !url.includes('?')
    && !url.includes('#');
  if (eligibleForSlashRetry) {
    try {
      const retry = await fetchOnce(url + '/');
      if (retry.ok) res = retry;
    } catch { /* fall through, original 404 wins */ }
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

/**
 * Extract a version string from page text using a regex.
 *
 * Critical: this strips HTML tags before running the regex, because that's
 * what discoverUpdateSource does when it FINDS the pattern. Without this
 * matching pre-processing the saved patterns (which look for things like
 * "version: 1.2.3" in clean text) would never match raw HTML where there
 * are tags between the keyword and the digits (e.g. "<strong>version:</strong> 1.2.3").
 *
 * We try the stripped text first, and if no match is found we fall back to
 * the raw HTML — covers patterns that were specifically designed against
 * unstripped HTML in the bundled registry.
 */
function versionFromMatch(m) {
  // Several capture groups = the pieces of one version, joined with dots.
  // Lets a source read versions a vendor writes without separators, e.g.
  // Xfer's download names "OTT_137" / "DimensionExpander_124", via
  // `DimensionExpander_(\d)(\d)(\d)` → "1.2.4". No existing source has
  // more than one capture group, so single-group behavior is unchanged.
  const parts = m.slice(1).filter((g) => g != null && g !== '');
  if (parts.length > 1) return parts.map((g) => g.trim()).join('.');
  // One non-empty group: return it even when it isn't group 1, so an
  // alternation like `v(1.2.3) - Update|New Features in version (1.2.3)`
  // yields the version rather than the whole matched phrase.
  if (parts.length === 1) return parts[0].trim();
  return m[0].trim();
}

function numericParts(v) {
  return String(v).split(/[^0-9]+/).filter(Boolean).map((n) => parseInt(n, 10));
}

function versionGreater(a, b) {
  const pa = numericParts(a); const pb = numericParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0; const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

// pick: 'first' (default) or 'max' — see `versionPick` in registryLookup.
function extractVersion(text, regexSource, pick) {
  if (!regexSource) return null;
  let re;
  try { re = new RegExp(regexSource, 'i'); } catch { return null; }
  const stripped = stripHtml(text || '');
  if (pick === 'max' || pick === 'max-all') {
    // 'max' takes the highest match from the visible text, falling back to
    // the raw HTML only when the text has none. 'max-all' takes the highest
    // across BOTH, for pages where one version sits in the visible changelog
    // and a newer one only in embedded data (Plugin Alliance's installer
    // JSON, where the changelog can lag the actual download).
    let reG;
    try { reG = new RegExp(regexSource, 'gi'); } catch { return null; }
    let best = null;
    for (const body of [stripped, text || '']) {
      for (const m of body.matchAll(reG)) {
        const v = versionFromMatch(m);
        if (v && (best == null || versionGreater(v, best))) best = v;
      }
      if (best && pick === 'max') return best;
    }
    return best;
  }
  let m = stripped.match(re);
  if (!m) m = (text || '').match(re);
  if (!m) return null;
  return versionFromMatch(m);
}

/**
 * Compare two version strings. Returns:
 *   "outdated" if installed < latest
 *   "current"  if equal
 *   "ahead"    if installed > latest (e.g. user has a beta)
 *   "unknown"  if not comparable
 */
// True when every numeric segment of `latest` is matched exactly by
// the same-indexed segment of `installed`. Used to detect cases like
// installed = "11.6.0.2336" vs latest = "11.6.0", where the extra
// trailing segment is a build/internal identifier and the user
// effectively has the latest release. Both inputs are pre-split arrays
// of integers (NaN-safe via `|| 0`).
function leadingPartsMatch(installedParts, latestParts) {
  if (!installedParts.length || !latestParts.length) return false;
  if (installedParts.length <= latestParts.length) return false;
  for (let i = 0; i < latestParts.length; i++) {
    if ((installedParts[i] || 0) !== (latestParts[i] || 0)) return false;
  }
  return true;
}

// True when the INSTALLED version string isn't the product's own version,
// so comparing it would produce a confident wrong answer rather than an
// honest "don't know". Two cases:
//   * a vendor-declared placeholder (`placeholderVersions` on the registry
//     entry) — every `com.arturia.aax.*` bundle reports the AAX wrapper's
//     1.4.6 across all 76 Arturia products, while the VST3/AU/VST copies of
//     the same plugins report the real one. That one string produced 55
//     false "outdated" and 20 false "ahead" in a single library.
//   * an all-zero version (0, 0.0, 0.0.0), which means the scanner found no
//     version at all — not that the plugin is ancient. Focusrite's Red 2 EQ
//     and Red 3 Compressor report 0.0.0 and were being called outdated.
// Callers report `unknown` and still surface the fetched version, so the
// user sees what the vendor publishes and can compare by hand.
const NONINFORMATIVE_MESSAGE =
  'This copy does not report its own version — compare against the page by hand';

function isNonInformativeVersion(reg, installed) {
  const v = String(installed || '').trim();
  if (!v) return true;
  if (/^v?0+(?:\.0+)*$/i.test(v)) return true;
  return ((reg && reg.placeholderVersions) || []).some(
    (p) => String(p).trim().toLowerCase() === v.toLowerCase(),
  );
}

// A vendor-documented mismatch between the version it publishes and the
// version its plug-in reports: Cradle's notes for God Particle 1.2.5.0 say
// "the version number shown in the plug-in GUI remains the same as the
// previous version, and therefore only Cradle Hub displays the latest".
// Registry `versionReportsAs: { "1.2.5.0": "1.2.4" }` (product-level) maps
// the published version to what the up-to-date bundle reports. Exact
// strings only, so a later release that fixes the label (or a new version)
// compares normally again.
function reportsAsMatch(reg, installed, latest) {
  const map = reg && reg.versionReportsAs;
  if (!map || !latest || !installed) return false;
  const want = map[String(latest).trim()];
  if (want == null) return false;
  // A vendor can ship each format with its own stale label (Xfer's OTT 1.3.7
  // installer carries a 1.3.1 VST3 and a 1.25 AAX), so a list is allowed.
  return (Array.isArray(want) ? want : [want])
    .some((w) => compareVersions(installed, String(w)) === 'current');
}

function verdictFor(reg, installed, latest) {
  if (isNonInformativeVersion(reg, installed)) return 'unknown';
  if (reportsAsMatch(reg, installed, latest)) return 'current';
  return compareVersions(installed, latest);
}

function reportsAsNote(reg, installed, latest) {
  return reportsAsMatch(reg, installed, latest)
    ? { reportsAs: true, message: `The vendor's ${latest} reports itself as ${installed}` }
    : {};
}

function compareVersions(installed, latest) {
  if (!installed || !latest) return 'unknown';
  // Pre-split both strings into numeric tuples — we use this for the
  // build-metadata check regardless of which compare path semver takes.
  const a = installed.split(/[.\-_]/).map((x) => parseInt(x, 10) || 0);
  const b = latest.split(/[.\-_]/).map((x) => parseInt(x, 10) || 0);

  // Try semver first, falling back to a numeric tuple comparison.
  const sInstalled = semver.coerce(installed);
  const sLatest = semver.coerce(latest);
  if (sInstalled && sLatest) {
    const cmp = semver.compare(sInstalled, sLatest);
    if (cmp < 0) return 'outdated';
    if (cmp > 0) {
      // Before declaring "ahead", check if the installed version is
      // just the latest plus a trailing build number. Example:
      // installed "11.6.0.2336", latest "11.6.0" — semver coerces both
      // to 11.6.0 so this branch usually doesn't fire, but some vendors
      // ship strings semver chokes on and we land here unintentionally.
      // Either way, leading-parts-match means the user has the latest
      // release with internal build metadata appended, not a true beta.
      if (leadingPartsMatch(a, b)) return 'current';
      return 'ahead';
    }
    return 'current';
  }

  // Fallback: numeric tuple comparison. Same build-metadata rule
  // applies — if every segment of `latest` matches the same-indexed
  // segment of `installed` and `installed` simply has more parts,
  // treat it as current rather than ahead.
  if (leadingPartsMatch(a, b)) return 'current';
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av < bv) return 'outdated';
    if (av > bv) return 'ahead';
  }
  return 'current';
}

/** Cap concurrency. Run `tasks` (functions returning promises) N at a time. */
async function runWithConcurrency(tasks, n) {
  const results = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(n, tasks.length) }, async () => {
    while (i < tasks.length) {
      const idx = i++;
      try {
        results[idx] = await tasks[idx]();
      } catch (err) {
        results[idx] = { error: String(err && err.message || err) };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Check updates for a list of scanned items.
 *
 * @param {Array} items - items returned from scanLibrary
 * @param {object} [opts]
 * @param {function} [opts.onProgress] - called with { phase, current, total, message }
 *                   each time an item is checked
 * @returns {Array} status records, one per item
 */

// Some formats ship a wrapper whose plist version says nothing about the
// product (every Arturia AAX reports the wrapper's 1.4.6; Focusrite's VST3s
// report 0.0.0). When that happens and another format of the SAME product
// reports a real version, compare that instead of giving up with "unknown".
// Vendors in this situation install every format from one installer, so the
// sibling's version is the best evidence there is; the result says so.
function familyKeyForVersion(item) {
  const strip = (x) => String(x || '').toLowerCase()
    .replace(/\b(vst3|vst2|vst|aax|audiounit|au|clap)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
  return `${strip(item.developer)}|${strip(item.name)}`;
}

function buildSiblingVersions(items) {
  const map = new Map();
  for (const it of items) {
    if (!it || isNonInformativeVersion(it.registry || {}, it.version)) continue;
    const k = familyKeyForVersion(it);
    const prev = map.get(k);
    if (!prev || compareVersions(prev.version, String(it.version)) === 'outdated') {
      map.set(k, { version: String(it.version), format: it.format || null });
    }
  }
  return map;
}

/**
 * Second-source cross-check (Homebrew casks, apps only). The primary
 * result stands unless the cask shows a NEWER release within the installed
 * major — then the primary source missed something (a stale Sparkle feed, a
 * page reading the wrong line, no source at all), and the item is raised to
 * "outdated" with the cask's version. Never lowers a result. Different
 * majors are ignored: a few casks version differently from the app.
 */
const CROSS_CHECK_OVERRIDABLE = new Set(['current', 'ahead', 'unknown', 'no-source', 'manual-check', 'parse-failed', 'error', 'outdated']);
function majorOf(v) { const c = semver.coerce(String(v || '')); return c ? c.major : null; }
// Statuses with no real answer, which a matching Homebrew version can turn
// into a confirmed "current".
const CONFIRMABLE = new Set(['no-source', 'manual-check', 'unknown', 'parse-failed', 'error']);

function applyCrossCheck(items, results, index) {
  if (!index) return;
  const byId = new Map(items.map((it) => [it.id, it]));
  for (const r of results) {
    if (!r || !CROSS_CHECK_OVERRIDABLE.has(r.status)) continue;
    const item = byId.get(r.id);
    if (!item || isNonInformativeVersion(item.registry || {}, item.version)) continue;
    const hit = homebrew.lookup(index, item);
    if (!hit || !hit.version) continue;
    if (majorOf(item.version) !== majorOf(hit.version)) continue;
    const cmp = compareVersions(item.version, hit.version);
    // No answer from the usual source, and Homebrew's version is the one
    // installed (or older): that is a confirmed "up to date", not a gap.
    if ((cmp === 'current' || cmp === 'ahead') && CONFIRMABLE.has(r.status)) {
      r.crossCheck = { source: 'homebrew', token: hit.token, version: hit.version, primaryStatus: r.status, primaryLatest: r.latestVersion || null };
      r.status = 'current';
      r.latestVersion = hit.version;
      r.installedVersion = r.installedVersion || item.version;
      if (!r.updateUrl) r.updateUrl = `https://formulae.brew.sh/cask/${hit.token}`;
      delete r.message;
      continue;
    }
    if (cmp !== 'outdated') continue;
    if (r.status === 'outdated') {
      if (r.latestVersion && compareVersions(r.latestVersion, hit.version) !== 'outdated') continue;
    }
    r.crossCheck = { source: 'homebrew', token: hit.token, version: hit.version, primaryStatus: r.status, primaryLatest: r.latestVersion || null };
    r.status = 'outdated';
    r.latestVersion = hit.version;
    r.installedVersion = r.installedVersion || item.version;
    if (!r.updateUrl) r.updateUrl = `https://formulae.brew.sh/cask/${hit.token}`;
    delete r.message;
  }
}

async function checkUpdatesForItems(items, opts = {}) {
  const siblingVersions = buildSiblingVersions(Array.isArray(opts.allItems) ? opts.allItems : items);
  function siblingFor(item, reg) {
    if (!isNonInformativeVersion(reg, item.version)) return null;
    return siblingVersions.get(familyKeyForVersion(item)) || null;
  }
  function compareVersionFor(item, reg) {
    const sib = siblingFor(item, reg);
    return sib ? sib.version : item.version;
  }
  function siblingNote(item, reg) {
    const sib = siblingFor(item, reg);
    if (!sib) return {};
    return {
      installedFromSibling: sib,
      message: `This ${item.format || 'copy'} doesn't report a real version, so Plugr compared the ${sib.format || 'other format'}'s ${sib.version}.`,
    };
  }
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const total = items.length;
  let done = 0;

  const pageCache = new Map(); // url -> Promise<text>
  const renderCache = new Map(); // url -> Promise<text> (browser-rendered)

  function renderOnce(url) {
    if (renderCache.has(url)) return renderCache.get(url);
    const p = renderText(url);
    renderCache.set(url, p);
    return p;
  }

  function fetchOnce(url) {
    if (pageCache.has(url)) return pageCache.get(url);
    const p = fetchText(url).catch((err) => {
      throw err;
    });
    pageCache.set(url, p);
    return p;
  }

  function emitProgress(item) {
    done++;
    onProgress({ phase: 'updates', current: done, total, message: `Checked ${item.name}` });
  }

  const tasks = items.map((item) => async () => {
    const reg = item.registry || {};

    // Try Sparkle FIRST when the bundle declared an appcast URL — that's
    // structured version data straight from the developer, far more
    // reliable than HTML scraping. Sparkle URLs from the registry (added
    // by users) are also honored.
    const sparkleUrl = item.sparkleFeedUrl || reg.sparkleUrl;
    if (sparkleUrl) {
      try {
        const sp = await checkSparkleFeed(sparkleUrl);
        if (sp && sp.latest && sp.latest.version) {
          const latest = sp.latest.version;
          const cmp = verdictFor(reg, compareVersionFor(item, reg), latest);
          // A feed whose newest entry is OLDER than the installed build is
          // stale: the app evidently updates from somewhere else (iLok
          // License Manager's plist still names a 5.0.0 appcast while the
          // app checks PACE's own endpoint and installs 6.x). Don't report
          // "ahead" off it -- fall through to the registry source if there
          // is one.
          if (cmp === 'ahead' && reg.updateUrl && reg.versionRegex) throw new Error('stale sparkle feed');
          emitProgress(item);
          return {
            id: item.id,
            status: cmp,
            message: cmp === 'unknown' ? NONINFORMATIVE_MESSAGE : undefined,
            ...reportsAsNote(reg, item.version, latest),
            ...siblingNote(item, reg),
            latestVersion: latest,
            installedVersion: item.version,
            homepage: reg.homepage,
            updateUrl: sp.latest.downloadUrl || sparkleUrl,
            sparkle: true,
          };
        }
      } catch { /* fall through to URL+regex if available */ }
    }

    // Declared not update-checkable (see registryLookup.notCheckable).
    // Answered before every source branch so it holds whether or not the
    // entry also carries a URL.
    if (reg.notCheckable || isNotCheckableName(item.name)) {
      emitProgress(item);
      return {
        id: item.id,
        status: 'not-applicable',
        homepage: reg.homepage,
        message: 'Not an updatable product — nothing to check',
      };
    }
    if (!item.registry) {
      emitProgress(item);
      return { id: item.id, status: 'no-source', message: 'No registry entry for this plugin' };
    }
    // URL but no regex → the user opted into "I'll check manually" when
    // Plugr couldn't auto-detect the version. Surface a clickable link
    // instead of treating it as no-source.
    if (reg.updateUrl && !reg.versionRegex) {
      emitProgress(item);
      return {
        id: item.id,
        status: 'manual-check',
        updateUrl: reg.updateUrl,
        homepage: reg.homepage,
        message: 'Auto-detect not possible — open the page to check manually',
      };
    }
    if (!reg.updateUrl || !reg.versionRegex) {
      emitProgress(item);
      return {
        id: item.id,
        status: 'no-source',
        message: 'No update URL/regex configured — try Find update source',
        homepage: reg.homepage,
        downloadsUrl: reg.downloadsUrl,
      };
    }
    try {
      let html;
      let viaRender = false;
      // Sources known to need a browser go straight there; everything else
      // takes the cheap path first.
      if (reg.render && renderAvailable()) {
        html = await renderOnce(reg.updateUrl);
        viaRender = true;
      } else {
        html = await fetchOnce(reg.updateUrl);
      }
      let latest = extractVersion(html, reg.versionRegex, reg.versionPick);
      // One-shot escalation: the pattern failed AND what came back looks
      // like a bot check or an empty JS shell rather than a real page.
      // This is what lets a vendor that silently starts using Cloudflare
      // keep working without anyone editing the registry.
      if (!latest && !viaRender && renderAvailable() && looksBlockedOrEmpty(html)) {
        try {
          html = await renderOnce(reg.updateUrl);
          viaRender = true;
          latest = extractVersion(html, reg.versionRegex, reg.versionPick);
        } catch { /* render failed; fall through to parse-failed below */ }
      }
      if (!latest) {
        emitProgress(item);
        return {
          id: item.id,
          status: 'parse-failed',
          message: viaRender
            ? 'Opened the page in a browser but the version pattern did not match'
            : 'Fetched page but version pattern did not match',
          homepage: reg.homepage,
          updateUrl: reg.updateUrl,
          via: viaRender ? 'render' : undefined,
        };
      }
      const cmp = verdictFor(reg, compareVersionFor(item, reg), latest);
      emitProgress(item);
      return {
        id: item.id,
        status: cmp,
        message: cmp === 'unknown' ? NONINFORMATIVE_MESSAGE : undefined,
        ...reportsAsNote(reg, item.version, latest),
            ...siblingNote(item, reg),
        latestVersion: latest,
        installedVersion: item.version,
        // Marks a result that only exists because the page was rendered in
        // a browser. Without this a successful render is indistinguishable
        // from a plain fetch, which made the feature look like it had never
        // run at all when it had.
        via: viaRender ? 'render' : undefined,
        homepage: reg.homepage,
        updateUrl: reg.updateUrl,
      };
    } catch (err) {
      // A hard failure (403, connection reset) is worth one browser
      // attempt too: some hosts reject a plain request outright instead
      // of serving an interstitial, so there is no body to inspect and
      // the looksBlockedOrEmpty() escalation above never gets a chance.
      // valhalladsp.com is the case that prompted this.
      if (!reg.render && renderAvailable()) {
        try {
          const rendered = await renderOnce(reg.updateUrl);
          const latest = extractVersion(rendered, reg.versionRegex, reg.versionPick);
          if (latest) {
            const cmp = verdictFor(reg, compareVersionFor(item, reg), latest);
            emitProgress(item);
            return {
              id: item.id,
              status: cmp,
            message: cmp === 'unknown' ? NONINFORMATIVE_MESSAGE : undefined,
            ...reportsAsNote(reg, item.version, latest),
            ...siblingNote(item, reg),
              latestVersion: latest,
              installedVersion: item.version,
              via: 'render',
              homepage: reg.homepage,
              updateUrl: reg.updateUrl,
            };
          }
        } catch { /* fall through to the error result below */ }
      }
      emitProgress(item);
      return {
        id: item.id,
        status: 'error',
        message: String(err && err.message || err),
        homepage: reg.homepage,
        updateUrl: reg.updateUrl,
      };
    }
  });

  const results = await runWithConcurrency(tasks, MAX_CONCURRENT);
  if (opts.crossCheck !== false) {
    try {
      const index = opts.homebrewIndex || await homebrew.loadIndex();
      applyCrossCheck(items, results, index);
    } catch { /* second source is best-effort; never fail a check over it */ }
  }
  return { results, checkedAt: new Date().toISOString() };
}

/**
 * Test a candidate update source WITHOUT saving it: fetch the page and
 * try the regex, returning why it failed so the UI can explain the cause.
 *   { ok:true,  version:'1.2.3' }                 — version detected
 *   { ok:false, reason:'no-match' }               — page loaded, but no
 *                                                    version found with the
 *                                                    pattern (JS-rendered
 *                                                    page, non-text version,
 *                                                    or wrong pattern)
 *   { ok:false, reason:'fetch-failed', error }    — page couldn't be loaded
 *                                                    (down / moved / blocking)
 */
async function testSource(url, regexSource, pick) {
  if (!url) return { ok: false, reason: 'fetch-failed', error: 'No URL provided' };
  let text;
  let viaRender = false;
  try {
    text = await fetchText(url);
  } catch (err) {
    // A hard failure is still worth one browser attempt: some hosts reject
    // the plain request outright rather than serving an interstitial.
    if (renderAvailable()) {
      try { text = await renderText(url); viaRender = true; }
      catch { return { ok: false, reason: 'fetch-failed', error: String((err && err.message) || err) }; }
    } else {
      return { ok: false, reason: 'fetch-failed', error: String((err && err.message) || err) };
    }
  }
  let version = extractVersion(text, regexSource, pick);
  if (!version && !viaRender && renderAvailable() && looksBlockedOrEmpty(text)) {
    try {
      text = await renderText(url);
      viaRender = true;
      version = extractVersion(text, regexSource, pick);
    } catch { /* keep the no-match result below */ }
  }
  if (version) return viaRender ? { ok: true, version, via: 'render' } : { ok: true, version };
  return { ok: false, reason: 'no-match', via: viaRender ? 'render' : undefined };
}

module.exports = {
  applyCrossCheck,
  checkUpdatesForItems,
  compareVersions,
  extractVersion,
  testSource,
};
