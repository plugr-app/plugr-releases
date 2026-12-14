'use strict';
/**
 * Homebrew cask index — a SECOND, independent version source for apps.
 *
 * Plugr's primary sources (Sparkle feed, registry page+regex) can be wrong
 * in ways that look healthy: iLok License Manager's plist names a Sparkle
 * appcast frozen at 5.0.0, so Plugr reported "Newer than registry" for two
 * months while 6.0.2 was out. Homebrew's cask metadata is maintained by
 * people who install these apps for a living and is refreshed constantly,
 * so it is a good tie-breaker: when it says an app has a newer release
 * within the same major, the primary source missed something.
 *
 * The full index is ~20 MB, so it is fetched at most once a day and only a
 * slim map is kept (on disk when Electron is available, else in memory).
 *
 * Only ever used to RAISE a result to "outdated". A cask that is older than
 * the installed app is ignored (casks can lag), and a different major is
 * ignored (some casks version differently from the app itself).
 */

const fs = require('fs');
const path = require('path');
const { httpGet } = require('./httpFetch.cjs');

const INDEX_URL = 'https://formulae.brew.sh/api/cask.json';
const TTL_MS = 24 * 60 * 60 * 1000;

let memo = null; // { fetchedAt, byBundle, byApp }
let inflight = null;

function cacheFile() {
  try {
    // eslint-disable-next-line global-require
    const { app } = require('electron');
    if (app && app.getPath) return path.join(app.getPath('userData'), 'homebrew-cask-index.json');
  } catch { /* not in Electron */ }
  return null;
}

function cleanVersion(v) {
  if (!v || typeof v !== 'string') return null;
  if (/^latest$/i.test(v)) return null;
  // "1.2.3,4567" and "1.2.3:4567" carry a build after the separator.
  const head = v.split(/[,:]/)[0].trim();
  return /^\d/.test(head) ? head : null;
}

const BUNDLE_IN_PATH = /(?:Preferences|Saved Application State|Caches|HTTPStorages|Application Scripts|Containers|WebKit)\/([A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+){2,})(?=\.plist|\.savedState|\/|\*|"|$)/g;

/** Build the slim lookup from the raw cask array. Exported for tests. */
function buildIndex(casks) {
  const byApp = {};
  const bundleOwners = {}; // bundleId -> Set(token)
  const verOf = {};
  for (const c of casks || []) {
    if (!c || !c.token || c.token.includes('@')) continue; // @beta, @nightly…
    if (c.deprecated || c.disabled) continue;
    const ver = cleanVersion(c.version);
    if (!ver) continue;
    verOf[c.token] = ver;
    for (const a of c.artifacts || []) {
      if (!a || typeof a !== 'object') continue;
      if (Array.isArray(a.app)) {
        for (const entry of a.app) {
          const name = typeof entry === 'string' ? entry : null;
          if (name) byApp[path.basename(name).toLowerCase()] = [c.token, ver];
        }
      }
      for (const key of ['uninstall', 'zap']) {
        if (!a[key]) continue;
        const s = JSON.stringify(a[key]);
        let m;
        BUNDLE_IN_PATH.lastIndex = 0;
        while ((m = BUNDLE_IN_PATH.exec(s))) {
          const id = m[1].toLowerCase();
          (bundleOwners[id] = bundleOwners[id] || new Set()).add(c.token);
        }
        // uninstall: [{ quit: "com.foo.app" | [...] }]
        const quits = s.match(/"quit":\s*(\[[^\]]*\]|"[^"]+")/g) || [];
        for (const q of quits) {
          for (const id of q.match(/"([A-Za-z0-9][A-Za-z0-9.-]+\.[A-Za-z0-9-]+)"/g) || []) {
            const clean = id.replace(/"/g, '').toLowerCase();
            if (clean === 'quit') continue;
            (bundleOwners[clean] = bundleOwners[clean] || new Set()).add(c.token);
          }
        }
      }
    }
  }
  const byBundle = {};
  for (const [id, owners] of Object.entries(bundleOwners)) {
    if (owners.size !== 1) continue; // ambiguous — shared helper ids etc.
    const token = [...owners][0];
    byBundle[id] = [token, verOf[token]];
  }
  return { byBundle, byApp };
}

async function loadIndex() {
  if (memo && Date.now() - memo.fetchedAt < TTL_MS) return memo;
  if (inflight) return inflight;
  inflight = (async () => {
    const file = cacheFile();
    if (file) {
      try {
        const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (disk && Date.now() - disk.fetchedAt < TTL_MS) { memo = disk; return memo; }
      } catch { /* none yet */ }
    }
    const res = await httpGet(INDEX_URL, { timeoutMs: 60000 });
    if (!res || !res.ok) throw new Error(`cask index HTTP ${res && res.status}`);
    const raw = JSON.parse(await res.text());
    memo = { fetchedAt: Date.now(), ...buildIndex(raw) };
    if (file) { try { fs.writeFileSync(file, JSON.stringify(memo)); } catch { /* best effort */ } }
    return memo;
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Setapp and Mac App Store builds update through their own stores. */
function isStoreBuild(item) {
  const p = item && item.path;
  if (!p) return true;
  if (/\/Setapp\//i.test(p)) return true;
  try { if (fs.existsSync(path.join(p, 'Contents', '_MASReceipt'))) return true; } catch { /* ignore */ }
  return false;
}

/** → { token, version } or null. */
function lookup(index, item) {
  if (!index || !item || item.format !== 'App' || isStoreBuild(item)) return null;
  const id = String(item.identifier || '').toLowerCase();
  let hit = id && index.byBundle[id];
  if (!hit) hit = index.byApp[path.basename(item.path).toLowerCase()];
  return hit ? { token: hit[0], version: hit[1] } : null;
}

module.exports = { loadIndex, buildIndex, lookup, cleanVersion, INDEX_URL };
