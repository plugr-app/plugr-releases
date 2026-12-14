// Project ↔ library matcher. Pure, no Node/Electron — runs in the
// renderer and the main process tests alike.
//
// Inputs:
//   - projects: [{ id, path, name, dawType, plugins: [{ name, identifier?, format?, count }] }]
//   - libraryItems: [{ id, name, identifier?, format, ... }]  (post-overrides)
//
// Outputs:
//   - projectsByLibraryId: Map<itemId, [projectId]>
//   - countByLibraryId: Map<itemId, totalInstancesAcrossProjects>
//   - unmatchedReferences: [{ key, name, format?, identifier?, count, projectIds }]
//   - usedItemIds: Set<itemId> (any item used in at least one project)
//   - mostUsed: [{ itemId, projectCount, instanceCount }] sorted desc
//
// Match priority:
//   1. Exact identifier match (VST3 DeviceId, VST2 'vst2:NNN', AU
//      'au:type:subtype:manu').
//   2. Normalized name + format match.
//   3. Normalized name alone (matches across formats — e.g. the same
//      plugin used as VST3 in one project and AU in another counts as
//      one plugin).

function normalizeName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Ableton Live 11+/12 writes AU components as decimal integers
// (<ComponentType Value="1635083896"/> = 'aufx'). Library items carry
// FourCC strings ('au:aufx:TlT5:Wvfc'), so convert before comparing.
function fourCC(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 0xffffffff) return String(v || '');
  const s = String.fromCharCode((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  return /^[\x20-\x7e]{4}$/.test(s) ? s : String(v);
}
function normalizeAuId(id) {
  const parts = String(id || '').split(':');
  if (parts[0] !== 'au') return String(id || '').toLowerCase();
  return ['au', ...parts.slice(1).map(fourCC)].join(':').toLowerCase();
}

// Names a DAW stores often carry decorations the bundle name doesn't:
// channel layout ("CLA Vocals Stereo", "Gate (Mono)"), the format
// ("BC Chorus 4 VST(Stereo)"), the vendor ("FabFilter Pro-Q 4") or an
// architecture tag ("x64"). Each variant is tried after the exact name.
// A separator is required, so "Boost" keeps its "st" and "Spectrau" its "au".
const LAYOUT_SUFFIX = /(?:(?:[\s_-]+\(?|\()\s*(?:stereo|mono|mono\/stereo|m\/s|5\.1|surround)\s*\)?|\s*\(\s*[ms]\s*\))\s*$/i;
const FORMAT_SUFFIX = /[\s_-]+(vst3?|au|aax|x64)\s*(\(.*\))?\s*$/i;
function nameVariants(name, devPrefixes) {
  const out = [];
  const add = (s) => { const n = normalizeName(s); if (n && n.length >= 2 && !out.includes(n)) out.push(n); };
  const raw = String(name || '');
  const exact = normalizeName(raw);
  if (exact) out.push(exact); // the stored name as-is, however short ("M1")
  let t = raw;
  for (let i = 0; i < 3; i++) t = t.replace(FORMAT_SUFFIX, '').replace(LAYOUT_SUFFIX, '');
  add(t);
  const nt = normalizeName(t);
  for (const d of devPrefixes || []) {
    if (nt.startsWith(d) && nt.length - d.length >= 3) { add(nt.slice(d.length)); break; }
  }
  return out;
}

function normalizeFormat(s) {
  const f = String(s || '').toUpperCase();
  if (f.startsWith('VST3')) return 'VST3';
  if (f.startsWith('VST')) return 'VST2';
  if (f === 'AU') return 'AU';
  if (f === 'AAX') return 'AAX';
  if (f === 'CLAP') return 'CLAP';
  return f || null;
}

/**
 * Build the cross-reference between projects and library items.
 */
export function buildProjectMatch(projects, libraryItems) {
  // Index library items by identifier, by AU FourCC tuple, by
  // (name,format), and by name.
  //
  // The AU FourCC index ("au:aufx:XfTT:XFER" → item) lets us resolve
  // a Logic project reference (which stores plugins as 4-tuple AU
  // descriptors) to the same library item that's identified elsewhere
  // by its macOS bundle ID. Without this, Logic project plugins would
  // ALWAYS be "not installed" even when the user has the plugin in
  // their library.
  const byIdent = new Map();
  const byAuKey = new Map();
  const byAuTail = new Map();   // "subtype:manufacturer" → item (lenient fallback)
  const byNameFormat = new Map();
  const byName = new Map();
  const byNameAll = new Map();    // normalized name → every item with it (any developer)
  const byDev = new Map();        // developer → items
  const byAuTypeSub = new Map();  // "type:subtype" → item, or null when ambiguous
  const bySubtype = new Map();    // "subtype" → item, or null when ambiguous
  const devPrefixes = new Set();
  const once = (map, k, it) => { if (!map.has(k)) map.set(k, it); else if (map.get(k) && map.get(k).id !== it.id && normalizeName(map.get(k).name) !== normalizeName(it.name)) map.set(k, null); };
  for (const it of libraryItems || []) {
    if (it.identifier) byIdent.set(String(it.identifier).toLowerCase(), it);
    const dn = normalizeName(it.developer);
    if (dn.length >= 3 && dn !== 'unknown') devPrefixes.add(dn);
    if (Array.isArray(it.auKeys)) {
      for (const k of it.auKeys) {
        if (typeof k !== 'string' || !k) continue;
        byAuKey.set(k.toLowerCase(), it);
        const p4 = k.toLowerCase().split(':');
        if (p4.length === 4) { once(byAuTypeSub, `${p4[1]}:${p4[2]}`, it); once(bySubtype, p4[2], it); }
        // Also index by (subtype, manufacturer) without the type byte
        // — handles cases where the project file recorded the AU as
        // a different type than the bundle declares (e.g. effect vs
        // music-effect variants of the same plugin).
        const parts = k.toLowerCase().split(':');
        if (parts.length === 4) byAuTail.set(`${parts[2]}:${parts[3]}`, it);
      }
    }
    const nf = normalizeName(it.name) + '|' + normalizeFormat(it.format);
    if (!byNameFormat.has(nf)) byNameFormat.set(nf, it);
    const n = normalizeName(it.name);
    if (n && !byName.has(n)) byName.set(n, it);
    if (n) { if (!byNameAll.has(n)) byNameAll.set(n, []); byNameAll.get(n).push(it); }
    const d = it.developer || '';
    if (!byDev.has(d)) byDev.set(d, []);
    byDev.get(d).push(it);
  }

  // Longest vendor names first, so "Plugin Alliance" wins over "Plugin".
  const devList = [...devPrefixes].sort((a, b) => b.length - a.length);

  const projectsByLibraryId = new Map();        // itemId -> Set<projectId>
  const countByLibraryId = new Map();           // itemId -> total instance count
  const unmatched = new Map();                  // key -> { ...ref, projectIds: Set, count }

  function bump(itemId, projectId, count) {
    if (!projectsByLibraryId.has(itemId)) projectsByLibraryId.set(itemId, new Set());
    projectsByLibraryId.get(itemId).add(projectId);
    countByLibraryId.set(itemId, (countByLibraryId.get(itemId) || 0) + (count || 1));
  }

  for (const proj of projects || []) {
    if (!proj || !proj.plugins) continue;
    for (const ref of proj.plugins) {
      let hit = null;
      const refId = ref.identifier ? normalizeAuId(ref.identifier) : null;
      if (refId) hit = byIdent.get(refId);
      // Logic / Ableton project files identify AU plugins by their
      // FourCC tuple ("au:aufx:XfTT:XFER") rather than by macOS bundle
      // ID. Resolve those to the library item whose own auKeys list
      // includes the same tuple.
      // Codes: an AU component tuple, or a VST2 unique ID (usually the
      // same four characters as the plugin's AU subtype).
      let codeHit = null;
      if (!hit && refId && refId.startsWith('au:')) {
        codeHit = byAuKey.get(refId) || null;
        const parts = refId.split(':');
        if (!codeHit && parts.length === 4) codeHit = byAuTail.get(`${parts[2]}:${parts[3]}`) || null;
        // Older scans recorded only type + subtype (no manufacturer).
        if (!codeHit && parts.length >= 3) codeHit = byAuTypeSub.get(`${parts[1]}:${parts[2]}`) || null;
      }
      const vst2Code = !hit && refId && refId.startsWith('vst2:') ? (bySubtype.get(fourCC(refId.slice(5)).toLowerCase()) || null) : null;
      // Names: the stored name, then without layout/format/vendor
      // decorations. When several developers share a name ("DeEsser"
      // from Waves and Softube), the one the code points at wins.
      const devHint = (codeHit || vst2Code) ? (codeHit || vst2Code).developer : null;
      const variants = nameVariants(ref.name, devList);
      const fmt = normalizeFormat(ref.format);
      // "Stereo"/"Mono" in the stored name is Waves' naming for its
      // components, so it breaks a tie toward Waves.
      const hadLayout = LAYOUT_SUFFIX.test(String(ref.name || ''));
      let nameHit = null;
      for (const v of variants) {
        const all = byNameAll.get(v);
        if (!all || !all.length) continue;
        nameHit = (devHint && all.find((x) => x.developer === devHint))
          || (hadLayout && all.find((x) => x.format === 'Waves'))
          || all.find((x) => normalizeFormat(x.format) === fmt)
          || all[0];
        break;
      }
      // A shell bundle (Waves' WaveShell registers every Waves plugin)
      // is only a last resort: the named plugin is the better answer.
      // Shell components are named after their bundle plus a variant
      // ("C1 comp Stereo" lives in the C1 bundle), so the longest bundle
      // name that starts the stored name wins.
      const isShell = (x) => !!x && /^waveshell/i.test(String(x.name || ''));
      const shellHit = isShell(codeHit) ? codeHit : (isShell(vst2Code) ? vst2Code : null);
      // Same for a Waves-style name with no code at all (VST3 refs carry
      // none): "IR1 full Stereo" is the IR-1 bundle.
      const prefixDev = shellHit ? shellHit.developer : (hadLayout && !nameHit && byDev.has('Waves') ? 'Waves' : null);
      if (!nameHit && prefixDev && variants.length) {
        const stem = variants[variants.length > 1 ? 1 : 0];
        let best = null;
        for (const x of byDev.get(prefixDev) || []) {
          if (isShell(x)) continue;
          const xn = normalizeName(x.name);
          if (xn.length >= 2 && stem.startsWith(xn) && (!best || xn.length > normalizeName(best.name).length)) best = x;
        }
        nameHit = best;
      }
      if (!hit && codeHit && !isShell(codeHit)) hit = codeHit;
      if (!hit && nameHit) hit = nameHit;
      // A VST2 code alone only counts when the names agree, since four
      // characters can coincide between unrelated plugins.
      if (!hit && vst2Code && !isShell(vst2Code)) {
        const cn = normalizeName(vst2Code.name);
        if (variants.some((v) => v.length >= 4 && (cn.includes(v) || v.includes(cn) || cn.slice(0, 5) === v.slice(0, 5)))) hit = vst2Code;
      }
      if (!hit) hit = codeHit || vst2Code || null;
      if (hit) {
        bump(hit.id, proj.id, ref.count || 1);
      } else {
        // Track unmatched. Key collapses identical refs across projects
        // so we don't show duplicates in the "Referenced but not
        // installed" list.
        const key = (ref.identifier
          ? String(ref.identifier).toLowerCase()
          : normalizeName(ref.name) + '|' + normalizeFormat(ref.format));
        if (!unmatched.has(key)) {
          unmatched.set(key, {
            key,
            name: ref.name,
            identifier: ref.identifier || null,
            format: ref.format || null,
            count: 0,
            projectIds: new Set(),
          });
        }
        const u = unmatched.get(key);
        u.count += (ref.count || 1);
        u.projectIds.add(proj.id);
      }
    }
  }

  // Materialize the convenience views the UI wants.
  const usedItemIds = new Set([...projectsByLibraryId.keys()]);
  const mostUsed = [...projectsByLibraryId.entries()]
    .map(([itemId, set]) => ({
      itemId,
      projectCount: set.size,
      instanceCount: countByLibraryId.get(itemId) || 0,
    }))
    .sort((a, b) => b.projectCount - a.projectCount || b.instanceCount - a.instanceCount);

  const unmatchedReferences = [...unmatched.values()]
    .map((u) => ({ ...u, projectIds: [...u.projectIds] }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    projectsByLibraryId,
    countByLibraryId,
    usedItemIds,
    mostUsed,
    unmatchedReferences,
  };
}

/**
 * Convenience: produce a Map<itemId, { projectCount, instanceCount, projects:[{id,name}] }>
 * with project names looked up from the projects array. Used by the
 * tooltip/popover that fires when you click a 'Used in N projects' badge.
 */
export function buildPerItemSummary(match, projects) {
  const projById = new Map(projects.map((p) => [p.id, p]));
  const out = new Map();
  for (const [itemId, set] of match.projectsByLibraryId.entries()) {
    const projList = [...set].map((id) => {
      const p = projById.get(id);
      return p ? { id: p.id, name: p.name, path: p.path, dawType: p.dawType } : { id };
    }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    out.set(itemId, {
      projectCount: set.size,
      instanceCount: match.countByLibraryId.get(itemId) || 0,
      projects: projList,
    });
  }
  return out;
}
