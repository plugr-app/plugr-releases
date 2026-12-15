import React, { useEffect, useState } from 'react';
import { DEALS_ENABLED } from '../util/features.js';

// "Get to know Plugr" — the rest of the tour, learned by doing. The
// first-run tour is three slides; everything else is a checklist that
// ticks itself off as the user actually uses each feature, so they
// still discover Projects, Update Managers, Deals and Tools over their
// first days without sitting through twelve slides up front. Progress
// is per Mac (localStorage); dismissing it is permanent.

const KEY = 'plugr.gettingStarted.v1';

export const GETTING_STARTED_ITEMS = [
  { id: 'check',     label: 'Check for updates' },
  { id: 'details',   label: 'Open a plugin’s details' },
  { id: 'filter',    label: 'Filter by update status' },
  { id: 'favorite',  label: 'Star a favorite' },
  { id: 'projects',  label: 'Look at your projects' },
  { id: 'managers',  label: 'Open Update Managers' },
  { id: 'deals',     label: 'Browse deals' },
  { id: 'tools',     label: 'Try the Tools tab' },
  { id: 'prefs',     label: 'Open Preferences' },
].filter((it) => DEALS_ENABLED || it.id !== 'deals');

function load() {
  try { return JSON.parse(window.localStorage.getItem(KEY) || 'null') || { done: {}, dismissed: false }; }
  catch { return { done: {}, dismissed: false }; }
}
function save(state) {
  try { window.localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* best-effort */ }
}

// Hook: pass the live signals; it records each item the first time its
// signal is true and returns the state plus a dismiss function.
export function useGettingStarted(signals) {
  const [state, setState] = useState(load);
  useEffect(() => {
    let changed = false;
    const done = { ...state.done };
    for (const it of GETTING_STARTED_ITEMS) {
      if (signals[it.id] && !done[it.id]) { done[it.id] = true; changed = true; }
    }
    if (changed) {
      const next = { ...state, done };
      setState(next);
      save(next);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [GETTING_STARTED_ITEMS.map((it) => !!signals[it.id]).join('')]);
  const dismiss = () => { const next = { ...state, dismissed: true }; setState(next); save(next); };
  return { state, dismiss };
}

export default function GettingStarted({ state, onDismiss, actions }) {
  const [open, setOpen] = useState(true);
  if (!state || state.dismissed) return null;
  const doneCount = GETTING_STARTED_ITEMS.filter((it) => state.done[it.id]).length;
  if (doneCount === GETTING_STARTED_ITEMS.length) return null;
  return (
    <div className="getting-started" role="region" aria-label="Get to know Plugr">
      <div className="getting-started-head">
        <button type="button" className="linkish getting-started-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          Get to know Plugr <span className="getting-started-count">{doneCount}/{GETTING_STARTED_ITEMS.length}</span>
        </button>
        <button type="button" className="getting-started-close" onClick={onDismiss} aria-label="Hide Get to know Plugr" title="Hide this list for good">×</button>
      </div>
      {open && (
        <ul className="getting-started-list">
          {GETTING_STARTED_ITEMS.map((it) => {
            const done = !!state.done[it.id];
            const act = actions && actions[it.id];
            return (
              <li key={it.id} className={done ? 'done' : ''}>
                <span className="getting-started-mark" aria-hidden="true">{done ? '✓' : '○'}</span>
                {act && !done
                  ? <button type="button" className="linkish" onClick={act}>{it.label}</button>
                  : <span>{it.label}</span>}
                {done && <span className="sr-only"> (done)</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
