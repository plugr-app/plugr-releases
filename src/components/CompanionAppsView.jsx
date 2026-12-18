import React, { useMemo, useState } from 'react';
import { naturalCompare, isMajorUpgrade, isUpdateMuted } from '../util/format.js';
import Icon from './Icon.jsx';

// "Companion Apps" tab — visual card grid of every companion installer
// detected across the user's library (Native Access, Waves Central,
// Plugin Alliance Installation Manager, iZotope Product Portal, etc.).
//
// Use case: it's the first of the month, the user wants to do a quick
// "update everything" pass. Instead of clicking into one plugin per
// developer, they open this tab and rip through them all in 30 seconds.
//
// Props:
//   items                — the library item array (after applyOverrides)
//   onOpenCompanionApp   — App.jsx callback that launches a given app
//   onCheckUpdates       — App.jsx callback that runs a full update check

export const MANAGER_SORT_OPTIONS = [
  { value: 'updates', label: 'Updates first' },
  { value: 'count', label: 'Most plugins' },
  { value: 'alpha', label: 'A → Z' },
];
const SORT_OPTIONS = [
  { value: 'updates', label: 'Updates first' },
  { value: 'count', label: 'Most plugins' },
  { value: 'alpha', label: 'A → Z' },
];

// Stable bright palette for app avatars when we don't have a real
// logo. Hashing the app name into the palette gives the same color
// across sessions, so the visual identity is consistent.
const AVATAR_PALETTE = [
  '#5B8DEF', '#7C5BEF', '#EF5B9C', '#EF7C5B', '#EFC55B',
  '#5BEFB1', '#5BC9EF', '#9CEF5B', '#EF5B5B', '#B15BEF',
];
function avatarColor(seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}
function avatarInitials(name) {
  if (!name) return '?';
  // Pull the first letter of up to the first two words, prefer
  // capital letters to keep it readable for names like "iZotope".
  const words = String(name).split(/[\s\-_]+/).filter(Boolean).slice(0, 2);
  return words.map((w) => w[0]).join('').toUpperCase().slice(0, 2);
}

export default function CompanionAppsView({ items, updates, onOpenCompanionApp, onCheckUpdates, onRescan, separateMajors = false, countKeyOf = null, sortBy: sortByProp }) {
  // The Sort control lives in the window's top bar (App.jsx) since the
  // tab lost its header bar; this view just applies the order.
  const sortBy = sortByProp || 'updates';
  const apps = useMemo(() => {
    const byKey = new Map();
    for (const it of items || []) {
      const c = it && it.registry && it.registry.companionApp;
      if (!c) continue;
      const key = c.path || c.bundleId || c.name;
      if (!key) continue;
      if (!byKey.has(key)) {
        byKey.set(key, {
          key,
          name: c.displayName || c.name || 'Companion app',
          path: c.path,
          bundleId: c.bundleId,
          appRef: c,
          pluginCount: 0,
          updateCount: 0,
          majorCount: 0,
          developers: new Set(),
          ids: [],
        });
      }
      const entry = byKey.get(key);
      // With formats combined, count plugins rather than files: every
      // format of a plugin shares one key.
      const ck = countKeyOf ? countKeyOf(it) : it.id;
      if (!entry.seen) entry.seen = { all: new Set(), upd: new Set(), major: new Set(), app: new Set(), plugin: new Set(), known: new Set(), unknown: new Set() };
      entry.seen.all.add(ck);
      entry.pluginCount = entry.seen.all.size;
      entry.ids.push(it.id);
      if (it.developer) entry.developers.add(it.developer);
      // Track whether each item is a plugin or an app, so the card can
      // pluralize correctly. Microsoft AutoUpdate / App Store / Adobe
      // Creative Cloud manage applications, not plugins.
      if (!entry.formats) entry.formats = { plugin: 0, app: 0 };
      const fmt = String(it.format || '').toLowerCase();
      if (fmt === 'app' || it.category === 'Application' || it.category === 'DAW') {
        entry.seen.app.add(ck);
      } else {
        entry.seen.plugin.add(ck);
      }
      entry.formats.app = entry.seen.app.size;
      entry.formats.plugin = entry.seen.plugin.size;
      // Count plugins managed by this app that have an outdated update.
      const u = updates && updates[it.id];
      // Muted ones don't count, and a whole new major (usually paid) is
      // counted apart: opening Native Access won't hand you 141 paid
      // iZotope upgrades, so they mustn't inflate its update badge.
      if (u && u.status === 'outdated' && !isUpdateMuted(it, u)) {
        if (separateMajors && isMajorUpgrade(it, u)) { entry.seen.major.add(ck); entry.majorCount = entry.seen.major.size; }
        else { entry.seen.upd.add(ck); entry.updateCount = entry.seen.upd.size; }
      }
      // A card may only say "Up to date" when Plugr could actually read a
      // version for every plugin. "Check manually", "No source yet" and
      // failed checks are not "current", they are "don't know".
      const st = u && u.status;
      if (st === 'current' || st === 'ahead' || st === 'outdated') entry.seen.known.add(ck);
      else if (st !== 'not-applicable') entry.seen.unknown.add(ck);
    }
    for (const e of byKey.values()) {
      let n = 0;
      for (const k of e.seen.unknown) if (!e.seen.known.has(k)) n++;
      e.unknownCount = n;
    }
    const arr = [...byKey.values()];
    for (const e of arr) {
      const f = e.formats || { plugin: 0, app: 0 };
      // Single-type apps get a specific label; mixed → "items" so we
      // don't lie about what's being managed.
      if (f.app > 0 && f.plugin === 0) e.unitLabel = e.pluginCount === 1 ? 'app' : 'apps';
      else if (f.plugin > 0 && f.app === 0) e.unitLabel = e.pluginCount === 1 ? 'plugin' : 'plugins';
      else e.unitLabel = e.pluginCount === 1 ? 'item' : 'items';
    }
    if (sortBy === 'alpha') {
      arr.sort((a, b) => naturalCompare(a.name, b.name));
    } else if (sortBy === 'updates') {
      // Updates first (most → fewest), then the ones Plugr couldn't fully
      // check ("No updates found", most unchecked first), and only then the
      // ones it confirmed up to date; ties by plugin count, then name.
      const tier = (x) => (x.updateCount > 0 ? 0 : x.unknownCount > 0 ? 1 : 2);
      arr.sort((a, b) =>
        tier(a) - tier(b) ||
        b.updateCount - a.updateCount ||
        b.unknownCount - a.unknownCount ||
        b.pluginCount - a.pluginCount ||
        naturalCompare(a.name, b.name)
      );
    } else {
      arr.sort((a, b) => b.pluginCount - a.pluginCount || naturalCompare(a.name, b.name));
    }
    return arr;
  }, [items, updates, sortBy, separateMajors, countKeyOf]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}>
      {/* No header bar (Josh, 2026-12-18): the cards already say what needs
       *  doing, Check for Updates is in the top bar, and "updates first"
       *  is the only order anyone used. */}
    <div style={pageStyle}>
      <div style={containerStyle}>
        {apps.length === 0 ? (
          <div style={emptyStyle}>
            <div style={{ fontSize: 32, marginBottom: 10, opacity: 0.5 }} aria-hidden="true">○</div>
            <div style={{ fontSize: 14, opacity: 0.7 }}>
              No companion apps detected in your library yet.
            </div>
            <div style={{ fontSize: 12, opacity: 0.55, marginTop: 6, maxWidth: 440, lineHeight: 1.5 }}>
              Once Plugr scans plugins from vendors that ship their own installers (Native Instruments, Waves, Plugin Alliance, iZotope, etc.), they'll appear here.
            </div>
          </div>
        ) : (
          <div style={gridStyle}>
            {apps.map((app) => (
              <CompanionCard
                key={app.key}
                app={app}
                onOpen={() => onOpenCompanionApp && onOpenCompanionApp(app.appRef)}
                onRescan={onRescan ? () => onRescan(app.ids) : null}
              />
            ))}
          </div>
        )}
      </div>
    </div>
    </div>
  );
}

// Module-level cache so icons aren't re-fetched on tab remount or scroll.
const __iconDataUrls = new Map();

function useAppIcon(filePath) {
  const [dataUrl, setDataUrl] = useState(() => (filePath ? __iconDataUrls.get(filePath) || null : null));
  React.useEffect(() => {
    if (!filePath) return;
    if (__iconDataUrls.has(filePath)) { setDataUrl(__iconDataUrls.get(filePath)); return; }
    let cancelled = false;
    (async () => {
      try {
        const api = window.pluginHub;
        if (!api || !api.getFileIcon) return;
        const res = await api.getFileIcon(filePath);
        if (cancelled) return;
        if (res && res.ok && res.dataUrl) {
          __iconDataUrls.set(filePath, res.dataUrl);
          setDataUrl(res.dataUrl);
        } else {
          // Cache the miss as null so we don't spam the IPC retrying.
          __iconDataUrls.set(filePath, null);
        }
      } catch { /* fall back to initials */ }
    })();
    return () => { cancelled = true; };
  }, [filePath]);
  return dataUrl;
}

function CompanionCard({ app, onOpen, onRescan }) {
  const [hover, setHover] = useState(false);
  // Pass the full descriptor so main.cjs can fall back to Spotlight
  // (mdfind by bundleId or name) when the registry path is wrong.
  const iconUrl = useAppIcon(useMemo(() => ({
    path: app.path,
    bundleId: app.bundleId,
    name: app.name,
    legacyNames: app.legacyNames || (app.appRef && app.appRef.legacyNames) || [],
  }), [app.path, app.bundleId, app.name, app.legacyNames, app.appRef]));
  const devs = [...app.developers];
  const visibleDevs = devs.slice(0, 3);
  const extraDevs = Math.max(0, devs.length - visibleDevs.length);
  const color = avatarColor(app.name);
  const initials = avatarInitials(app.name);

  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        ...cardStyle,
        borderColor: hover ? 'color-mix(in srgb, var(--accent) 45%, var(--line))' : 'var(--line, rgba(255,255,255,0.1))',
        transform: hover ? 'translateY(-2px)' : 'translateY(0)',
        boxShadow: hover
          ? '0 8px 24px rgba(0,0,0,0.10), 0 1px 3px rgba(0,0,0,0.06)'
          : '0 1px 2px rgba(0,0,0,0.04)',
      }}
    >
      {iconUrl ? (
        <img
          src={iconUrl}
          alt=""
          aria-hidden="true"
          style={iconImgStyle}
          draggable={false}
        />
      ) : (
        <div style={{ ...avatarStyle, background: `linear-gradient(135deg, ${color}, ${color}cc)` }}>
          {initials}
        </div>
      )}
      {onRescan && (
        // After the user has run this update app, Plugr's last scan is
        // stale; this re-reads just this app's plugins and re-checks them.
        <button
          type="button"
          className="card-corner-btn"
          onClick={onRescan}
          aria-label={`Rescan ${app.name}'s plugins`}
          title={`Already updated in ${app.name}? Re-read the installed versions of its ${app.pluginCount} ${app.unitLabel || 'plugins'} and check them again.`}
        >
          <Icon name="refresh" size={14} />
        </button>
      )}
      <div style={cardNameStyle} title={app.name}>{app.name}</div>
      {/* The thing to act on is the update count, so it leads. "Up to date"
       *  only when every plugin's version could be read. */}
      {app.updateCount > 0 ? (
        <div style={headlineStyle} title={`${app.updateCount} of its ${app.pluginCount} ${app.unitLabel || 'plugins'} have an update available`}>
          <span style={{ ...headlineNumStyle, color: 'var(--warn-text)' }}>{app.updateCount}</span>
          <span style={headlineLabelStyle}>update{app.updateCount === 1 ? '' : 's'}</span>
        </div>
      ) : app.unknownCount > 0 ? (
        <div style={headlineStyle} title={`No updates found for the ${app.pluginCount - app.unknownCount} it could check. ${app.unknownCount} publish no version Plugr can read, so open ${app.name} to be sure.`}>
          <span style={{ ...headlineLabelStyle, fontSize: 13, fontWeight: 600, color: 'var(--text)', marginLeft: 0 }}>No updates found</span>
        </div>
      ) : (
        <div style={headlineStyle}>
          <span style={{ ...headlineLabelStyle, color: 'var(--good-text)', fontSize: 13, fontWeight: 600, marginLeft: 0 }}>
            <Icon name="check" size={13} /> Up to date
          </span>
        </div>
      )}
      <div style={cardDevsStyle} title={devs.join(', ')}>
        {app.pluginCount.toLocaleString()} {app.unitLabel || (app.pluginCount === 1 ? 'plugin' : 'plugins')}
        {visibleDevs.length > 0 && <> · {visibleDevs.join(' · ')}</>}
        {extraDevs > 0 && <span style={{ opacity: 0.6 }}> +{extraDevs}</span>}
      </div>
      <div style={noteStyle}>
        {app.unknownCount > 0 && (
          <span title={`${app.unknownCount} of these don't publish a version Plugr can read (Check manually, No source yet or a failed check). Open ${app.name} to see them.`}>
            {app.unknownCount} not checked automatically
          </span>
        )}
        {app.unknownCount > 0 && app.majorCount > 0 && ' · '}
        {app.majorCount > 0 && (
          <span title={`${app.majorCount} plugin${app.majorCount === 1 ? ' has' : 's have'} a new major version out, which is usually a paid upgrade`}>
            {app.majorCount} major upgrade{app.majorCount === 1 ? '' : 's'}
          </span>
        )}
      </div>
      <button
        type="button"
        className={`btn ${app.updateCount > 0 ? 'primary' : app.unknownCount > 0 ? 'soft' : ''}`}
        onClick={onOpen}
        style={openBtnStyle}
        title={`Open ${app.name}`}
      >
        Open
      </button>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────
// Styles
// ───────────────────────────────────────────────────────────────
const rescanLinkStyle = {
  marginTop: 6, background: 'none', border: 'none', padding: 0,
  fontSize: 11, color: 'var(--muted, inherit)', opacity: 0.7,
  cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2,
};
const pageStyle = {
  flex: 1, minWidth: 0, minHeight: 0, overflow: 'auto',
  padding: '20px 20px 80px',
};
// Full width so the grid lines up with the header bar's left edge.
const containerStyle = {};
const headerStyle = { marginBottom: 24 };
const eyebrowStyle = {
  fontSize: 11, letterSpacing: '0.18em', fontWeight: 600,
  color: 'var(--accent-text)', marginBottom: 6, opacity: 0.85,
};
const titleStyle = { margin: '0 0 6px 0', fontSize: 30, fontWeight: 700, letterSpacing: '-0.01em' };
const subtleText = { fontSize: 13, opacity: 0.65, lineHeight: 1.5, margin: 0, maxWidth: 720 };

const toolbarStyle = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  marginBottom: 18, paddingBottom: 14,
  borderBottom: '1px solid var(--line, rgba(127,127,127,0.12))',
};
const countLabelStyle = { fontSize: 12, opacity: 0.65 };
const checkUpdatesButtonStyle = {
  padding: '6px 13px', fontSize: 12, fontWeight: 600,
  letterSpacing: '0.03em',
  border: '1px solid color-mix(in srgb, var(--accent) 35%, transparent)',
  borderRadius: 7,
  background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
  color: 'var(--accent-text)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  transition: 'background 140ms ease, border-color 140ms ease',
};
const sortLabelStyle = { fontSize: 11, opacity: 0.55, textTransform: 'uppercase', letterSpacing: '0.06em' };
const sortSelectStyle = {
  padding: '6px 10px', fontSize: 13, borderRadius: 6,
  border: '1px solid var(--line, rgba(255,255,255,0.12))',
  background: 'var(--bg-1, rgba(0,0,0,0.18))',
  color: 'inherit', fontFamily: 'inherit',
};

const gridStyle = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
  gap: 16,
};

const cardStyle = {
  position: 'relative',
  display: 'flex', flexDirection: 'column', alignItems: 'center',
  padding: '20px 18px 16px',
  borderRadius: 14,
  border: '1px solid var(--line, rgba(255,255,255,0.1))',
  background: 'var(--bg-2, rgba(255,255,255,0.03))',
  transition: 'transform 140ms ease, box-shadow 160ms ease, border-color 160ms ease',
  cursor: 'default',
  textAlign: 'center',
};
const iconImgStyle = {
  // No background, no shadow, no border-radius enforcement — the vendor
  // designed their icon (rounded square, circle, irregular shape).
  // We just give it a uniform max box and let the natural design show.
  // This also handles the visual variance between icons with their own
  // padding (Native Access) vs ones that fill the canvas (Waves Central):
  // both look right without us trying to homogenize them.
  width: 64, height: 64,
  marginBottom: 12,
  objectFit: 'contain',
  background: 'transparent',
};
const avatarStyle = {
  width: 56, height: 56, borderRadius: 14,
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  color: '#fff', fontSize: 20, fontWeight: 700, letterSpacing: '0.04em',
  marginBottom: 12,
  boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
};
const cardNameStyle = {
  fontSize: 14, fontWeight: 600, lineHeight: 1.3, marginBottom: 6,
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%',
};
const cardMetaStyle = {
  display: 'flex', alignItems: 'baseline', gap: 5,
  marginBottom: 8,
};
const pluginCountStyle = {
  fontSize: 22, fontWeight: 700,
  fontVariantNumeric: 'tabular-nums',
  color: 'var(--accent-text)',
  lineHeight: 1,
};
const pluginCountLabelStyle = {
  fontSize: 11, opacity: 0.55, textTransform: 'uppercase', letterSpacing: '0.06em',
};
const updateBadgeStyle = {
  display: 'inline-flex', alignItems: 'center', gap: 6,
  padding: '3px 9px',
  marginBottom: 10,
  borderRadius: 999,
  fontSize: 10.5, fontWeight: 600,
  letterSpacing: '0.04em',
  background: 'color-mix(in srgb, var(--warn, #ff9f5a) 18%, transparent)',
  color: 'var(--warn-text)',
  border: '1px solid color-mix(in srgb, var(--warn, #ff9f5a) 35%, transparent)',
};
const updateBadgeDotStyle = {
  width: 6, height: 6, borderRadius: '50%',
  background: 'var(--warn, #ff9f5a)',
  boxShadow: '0 0 0 3px color-mix(in srgb, var(--warn, #ff9f5a) 25%, transparent)',
};
const cardDevsStyle = {
  fontSize: 11, opacity: 0.6, lineHeight: 1.4, marginBottom: 2,
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%',
};
const openButtonStyle = {
  padding: '8px 18px', fontSize: 12, fontWeight: 600,
  letterSpacing: '0.04em', textTransform: 'uppercase',
  border: '1px solid', borderRadius: 8,
  cursor: 'pointer',
  transition: 'background 140ms ease, color 140ms ease, border-color 140ms ease',
  marginTop: 'auto',
};
const emptyStyle = {
  display: 'flex', flexDirection: 'column', alignItems: 'center',
  padding: '80px 20px', textAlign: 'center',
};

// Fixed height so a big number and a one-line status take the same room.
const headlineStyle = { height: 30, lineHeight: '30px', textAlign: 'center', marginBottom: 4, whiteSpace: 'nowrap' };
const headlineNumStyle = { fontSize: 24, fontWeight: 700, fontVariantNumeric: 'tabular-nums', lineHeight: 1 };
const headlineLabelStyle = { fontSize: 12, color: 'var(--muted)', display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 6 };
const actionsRowStyle = { display: 'flex', alignItems: 'center', gap: 6, marginTop: 'auto' };
const openBtnStyle = { height: 30, padding: '0 22px', fontSize: 12.5, fontWeight: 600, marginTop: 'auto' };

// One line each (full text on hover), so every card in a row is the same
// height without a gap above the button.
const noteStyle = { fontSize: 11, color: 'var(--muted)', minHeight: 15, marginBottom: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' };
