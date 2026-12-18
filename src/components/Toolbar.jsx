import React, { useState, useRef, useEffect } from 'react';
import { formatBytes, formatRelativeTime } from '../util/format.js';
import Icon from './Icon.jsx';

const SORTS = [
  { value: 'name', label: 'Name' },
  { value: 'developer', label: 'Developer' },
  { value: 'category', label: 'Category' },
  { value: 'recent', label: 'Version' },
  { value: 'size', label: 'Size' },
];

// The library's controls, split by what they do (2026-12-17). The tab bar
// and the old library toolbar were two stacked bars; they are one row now.
//   LibraryTopControls  - search, Scan, Check for Updates. Rendered in the
//                         tab bar's right cluster while the library tab is
//                         showing, so the top of the window is one row.
//   LibraryViewControls - Categorize, Sort, grid/list, Combine formats.
//                         They change how the list looks, so they sit in
//                         the header right above it.
// Search box for the top bar. It grows into the bar's free space and shrinks
// with the window; once the full hint would be cut off it becomes "Search".
export function TopSearch({ value, onChange, inputRef, hint, minHintWidth = 300 }) {
  const boxRef = useRef(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < minHintWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [minHintWidth]);
  return (
    <div className="topbar-search" ref={boxRef}>
      <Icon name="search" size={14} />
      <input
        ref={inputRef}
        type="search"
        placeholder={narrow ? 'Search' : hint}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function LibraryTopControls({
  scanning, checking, onScan, onCheckUpdates,
  search, onSearchChange, searchRef,
  outdatedCount, totalCount, coverage, scannedAt, updatesCheckedAt, totalBytes,
}) {
  // Library summary, as a card in the corner rather than three lines of
  // figures squeezed into the toolbar (Josh, 2026-12-14). It appears when
  // a scan or an update check finishes and stays until it's closed.
  const [summaryOpen, setSummaryOpen] = useState(false);
  const busy = !!(scanning || checking);
  const wasBusyRef = useRef(busy);
  useEffect(() => {
    if (wasBusyRef.current && !busy && totalCount > 0) setSummaryOpen(true);
    wasBusyRef.current = busy;
  }, [busy, totalCount]);
  useEffect(() => { if (busy) setSummaryOpen(false); }, [busy]);
  const summaryLines = [
    [totalCount > 0 ? `${totalCount.toLocaleString()} plugins and apps` : null, totalBytes ? formatBytes(totalBytes) : null],
    [outdatedCount > 0 ? `${outdatedCount} update${outdatedCount === 1 ? '' : 's'}` : 'All up to date', coverage && coverage.total > 0 ? `${coverage.pct}% auto-checked` : null],
    [scannedAt ? `Scanned ${formatRelativeTime(scannedAt)}` : null],
  ].map((l) => l.filter(Boolean).join(' · ')).filter(Boolean);
  return (
    <>
      {summaryOpen && summaryLines.length > 0 && (
        <div className="library-summary" role="status">
          <button type="button" className="library-summary-close" aria-label="Close" onClick={() => setSummaryOpen(false)}>×</button>
          <div className="library-summary-title">Your library</div>
          {summaryLines.map((l, i) => <div key={i} className={i === summaryLines.length - 1 ? 'library-summary-meta' : undefined}>{l}</div>)}
        </div>
      )}
      <TopSearch value={search} onChange={onSearchChange} inputRef={searchRef} hint="Search plugins, developers, categories…" />
      <button
        type="button"
        className={`btn topbar-btn icon-only ${scanning ? 'busy' : ''}`}
        onClick={onScan}
        disabled={scanning}
        title={scanning ? 'Scanning your plugin and app folders…' : `Scan library: look through your plugin and app folders again${scannedAt ? ` (last scanned ${formatRelativeTime(scannedAt)})` : ''}`}
        aria-label="Scan library"
      >
        {scanning ? <span className="btn-spinner" aria-hidden="true" /> : <Icon name="refresh" size={15} />}
      </button>
      <button
        type="button"
        className={`btn topbar-btn primary ${checking ? 'busy' : ''}`}
        onClick={onCheckUpdates}
        disabled={checking || totalCount === 0}
        title={checking ? 'Checking for updates…' : `Check every plugin for a newer version${updatesCheckedAt ? ` (last checked ${formatRelativeTime(updatesCheckedAt)})` : ''}${outdatedCount > 0 ? `. ${outdatedCount.toLocaleString()} update${outdatedCount === 1 ? '' : 's'} waiting now.` : ''}`}
      >
        {checking && <span className="btn-spinner" aria-hidden="true" />}
        {checking ? 'Checking…' : 'Check for Updates'}
      </button>
      <span className="topbar-divider" aria-hidden="true" />
    </>
  );
}

export function LibraryViewControls({
  onCategorize, uncategorizedCount, groupFormats, onToggleGroupFormats,
  sortBy, onSortChange, view, onViewChange,
}) {
  return (
    <div className="list-controls">
      {onCategorize && (
        <button type="button" className="btn ghost" onClick={onCategorize} title={`${uncategorizedCount || 'Some'} plugins have no category. Categorize them with help from your own AI (stays on your Mac)`}>
          <Icon name="sparkles" size={13} />
          <span className="lh-wide">Categorize</span>
          {uncategorizedCount > 0 && <span className="btn-count">{uncategorizedCount.toLocaleString()}</span>}
        </button>
      )}
      <div className="select-wrap">
        <label className="lh-wide">Sort</label>
        <select value={sortBy} onChange={(e) => onSortChange(e.target.value)} aria-label="Sort by">
          {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </div>
      <div className="view-toggle" role="group" aria-label="View mode">
        <button type="button" className={view === 'grid' ? 'active' : ''} onClick={() => onViewChange('grid')} title="Grid view" aria-pressed={view === 'grid'}>
          <Icon name="grid" size={14} />
        </button>
        <button type="button" className={view === 'list' ? 'active' : ''} onClick={() => onViewChange('list')} title="List view" aria-pressed={view === 'list'}>
          <Icon name="list" size={14} />
        </button>
      </div>
      {onToggleGroupFormats && (
        <button
          type="button"
          className={`btn icon-toggle ${groupFormats ? 'active' : ''}`}
          onClick={onToggleGroupFormats}
          aria-pressed={!!groupFormats}
          aria-label="Combine formats"
          title={groupFormats
            ? 'Combine formats: on. Each plugin appears once, with its VST3, AU, AAX and other formats together. Click to list every format separately.'
            : 'Combine formats: off. Every format is listed separately. Click to show each plugin once, with its formats together.'}
        >
          <Icon name="merge" size={15} strokeWidth={1.9} />
        </button>
      )}
    </div>
  );
}

// Global volume control for bounce playback. Speaker icon that opens
// a thin horizontal slider on click; click again (or click anywhere
// outside) to dismiss. The speaker glyph reflects three states —
// muted (0), low (0..0.5), high (>0.5) — so the current setting is
// readable at a glance without expanding. Clicking the speaker icon
// while expanded toggles mute (and remembers the previous level so
// "unmute" restores it).
export function VolumeControl({ value, onChange }) {
  const v = typeof value === 'number' ? value : 0.8;
  const [open, setOpen] = useState(false);
  const [lastNonZero, setLastNonZero] = useState(v > 0 ? v : 0.8);
  const ref = useRef(null);

  // Track the most recent non-zero level so the speaker-icon-as-mute-
  // toggle has something to restore to.
  useEffect(() => { if (v > 0) setLastNonZero(v); }, [v]);

  // Click-outside closes the popover. We listen on mousedown so a
  // single down-and-up inside still counts as one interaction
  // (avoids the popover flickering closed mid-drag).
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  function toggleMute() {
    if (v > 0) onChange && onChange(0);
    else onChange && onChange(lastNonZero || 0.8);
  }

  const muted = v === 0;
  const lowOnly = v > 0 && v <= 0.5;
  const pct = Math.round(v * 100);

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        className="btn icon-btn"
        onClick={() => setOpen((o) => !o)}
        onContextMenu={(e) => { e.preventDefault(); toggleMute(); }}
        title={muted ? 'Muted — click to open volume' : `Volume: ${pct}% (right-click to mute)`}
        aria-label="Volume"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        {/* Same line-icon set as the theme and help buttons beside it. */}
        <Icon name={muted ? 'volume-off' : (lowOnly ? 'volume-low' : 'volume')} size={15} />
      </button>
      {open && (
        <div style={{
          position: 'absolute',
          top: 'calc(100% + 6px)',
          right: 0,
          background: 'var(--surface, #1e2026)',
          border: '1px solid var(--border, rgba(255,255,255,0.12))',
          borderRadius: '8px',
          boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
          padding: '10px 14px',
          zIndex: 100,
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
        }}>
          <button
            type="button"
            onClick={toggleMute}
            title={muted ? 'Unmute' : 'Mute'}
            style={{
              background: 'transparent', border: 'none', color: 'inherit',
              padding: 0, cursor: 'pointer', display: 'flex', alignItems: 'center',
            }}
          >
            <Icon name={muted ? 'volume-off' : (lowOnly ? 'volume-low' : 'volume')} size={15} />
          </button>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={v}
            onChange={(e) => onChange && onChange(Number(e.target.value))}
            style={{ width: '140px', cursor: 'pointer', accentColor: 'var(--accent)' }}
            aria-label="Volume"
          />
          <span style={{
            fontSize: '11px', fontVariantNumeric: 'tabular-nums',
            opacity: 0.6, minWidth: '32px', textAlign: 'right',
          }}>
            {pct}%
          </span>
        </div>
      )}
    </div>
  );
}
