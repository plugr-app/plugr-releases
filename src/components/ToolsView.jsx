import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Icon from './Icon.jsx';

// Tools tab — small producer utilities, no IPC, no persistence.
//
// Redesigned 2026-12-18: no page title or "— SECTION —" dividers, one card
// style, and the tempo tools share ONE tempo — tap a tempo and "Use" sends
// it to the delay and pitch calculators; change it in either and both
// follow. Delay values copy on click. The Camelot reference is a real
// wheel instead of a 24-row table.

export default function ToolsView() {
  const [bpm, setBpm] = useState(120);
  return (
    <div className="tools-page">
      <div className="tools-grid">
        <TapTempo bpm={bpm} onUse={setBpm} />
        <DelayTimes bpm={bpm} setBpm={setBpm} />
        <PitchTempo bpm={bpm} setBpm={setBpm} />
        <CamelotWheel />
        <NoteFrequency />
        <DbGain />
      </div>
    </div>
  );
}

function ToolCard({ area, icon, title, desc, aside, children }) {
  return (
    <section className="tool-card" style={{ gridArea: area }}>
      <header className="tool-head">
        <span className="tool-icon" aria-hidden="true"><Icon name={icon} size={15} /></span>
        <div className="tool-head-text">
          <h3>{title}</h3>
          {desc && <p>{desc}</p>}
        </div>
        {aside && <div className="tool-head-aside">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

// A number field with a unit inside it ("120 BPM").
function NumField({ value, onChange, unit, min, max, step = 1, width = 112, label }) {
  return (
    <label className="tool-num" style={{ width }} title={label}>
      <input
        type="number" value={value} min={min} max={max} step={step}
        aria-label={label}
        onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
      />
      {unit && <span>{unit}</span>}
    </label>
  );
}

const fmtBpm = (v) => (Number.isFinite(v) && v > 0 ? (Math.round(v * 100) / 100).toString() : '—');

// ───────────────────────────────────────────────────────────────
// Tap tempo
// ───────────────────────────────────────────────────────────────
function TapTempo({ bpm: sharedBpm, onUse }) {
  const [taps, setTaps] = useState([]);
  const [armed, setArmed] = useState(false);
  const [pulse, setPulse] = useState(false);

  // Last 8 taps smooth the jitter; a gap over 2 s starts a new count.
  const bpm = useMemo(() => {
    if (taps.length < 2) return null;
    const iv = [];
    for (let i = 1; i < taps.length; i++) iv.push(taps[i] - taps[i - 1]);
    const avg = iv.reduce((s, x) => s + x, 0) / iv.length;
    return Number.isFinite(avg) && avg > 0 ? Math.round((60000 / avg) * 10) / 10 : null;
  }, [taps]);

  // Rounding (Josh): a tapped tempo is never really 117.9, so the readout
  // and "Use this BPM" round to the nearest whole beat by default; ½ and
  // exact are there for the rare half-tempo track. Remembered per Mac.
  const [round, setRound] = useState(() => {
    try { return localStorage.getItem('plugr.tapRound') || 'whole'; } catch { return 'whole'; }
  });
  const pickRound = (v) => { setRound(v); try { localStorage.setItem('plugr.tapRound', v); } catch { /* ignore */ } };
  const shown = bpm == null ? null
    : round === 'whole' ? Math.round(bpm)
      : round === 'half' ? Math.round(bpm * 2) / 2
        : bpm;
  const shownText = shown == null ? '—' : round === 'exact' ? shown.toFixed(1) : String(shown);

  const tap = useCallback(() => {
    const now = Date.now();
    setTaps((prev) => [...(prev.length && now - prev[prev.length - 1] > 2000 ? [] : prev), now].slice(-8));
    setPulse(true);
    setTimeout(() => setPulse(false), 90);
  }, []);

  useEffect(() => {
    if (!armed) return undefined;
    const handler = (e) => {
      if (e.code !== 'Space' && e.key !== ' ') return;
      const ae = document.activeElement;
      const tag = (ae && ae.tagName) || '';
      if ((tag === 'INPUT' && ae.type !== 'checkbox') || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      if (ae && typeof ae.blur === 'function') ae.blur();
      tap();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [armed, tap]);

  const sent = shown != null && Math.abs(shown - sharedBpm) < 0.01;
  return (
    <ToolCard area="tap" icon="target" title="Tap tempo" desc="Tap along to find a song's BPM.">
      <div className="tap-readout">
        <span className={`tap-bpm ${bpm != null ? 'on' : ''}`}>{shownText}</span>
        <span className="tap-unit">BPM</span>
      </div>
      <div className="tap-round" role="radiogroup" aria-label="Round the tempo">
        {[['whole', 'Whole'], ['half', '½'], ['exact', 'Exact']].map(([v, label]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={round === v}
            className={round === v ? 'on' : ''}
            onClick={() => pickRound(v)}
            title={v === 'whole' ? 'Round to the nearest whole BPM' : v === 'half' ? 'Round to the nearest half BPM' : 'Show the exact average (one decimal)'}
          >{label}</button>
        ))}
        {bpm != null && round !== 'exact' && <span className="tap-raw">measured {bpm.toFixed(1)}</span>}
      </div>
      <button type="button" className={`tap-pad ${pulse ? 'hit' : ''}`} onClick={(e) => { tap(); e.currentTarget.blur(); }}>
        {taps.length === 0 ? 'Tap' : `${taps.length} tap${taps.length === 1 ? '' : 's'}`}
      </button>
      <div className="tool-row">
        <label className="tool-check">
          <input type="checkbox" checked={armed} onChange={(e) => { setArmed(e.target.checked); e.target.blur(); }} />
          Tap with the Space bar
        </label>
        <span className="tool-spacer" />
        {taps.length > 0 && <button type="button" className="btn ghost tool-small" onClick={() => setTaps([])}>Reset</button>}
        {bpm != null && (
          <button
            type="button"
            className={`btn tool-small ${sent ? '' : 'primary'}`}
            onClick={() => onUse(shown)}
            title="Use this tempo in the delay and pitch calculators"
            disabled={sent}
          >
            {sent ? 'In use' : 'Use this BPM'}
          </button>
        )}
      </div>
    </ToolCard>
  );
}

// ───────────────────────────────────────────────────────────────
// Delay times (shared tempo)
// ───────────────────────────────────────────────────────────────
const NOTE_VALUES = [
  { name: '1/1', mul: 4 }, { name: '1/2', mul: 2 }, { name: '1/4', mul: 1 },
  { name: '1/8', mul: 0.5 }, { name: '1/16', mul: 0.25 }, { name: '1/32', mul: 0.125 },
];
function DelayTimes({ bpm, setBpm }) {
  const [copied, setCopied] = useState(null);
  const beatMs = bpm > 0 ? 60000 / bpm : 0;
  const ms = (v) => (Number.isFinite(v) && v > 0 ? v : null);
  const show = (v) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(1)} ms`);
  const copy = async (key, v) => {
    if (v == null) return;
    try { await navigator.clipboard.writeText(v.toFixed(1)); setCopied(key); setTimeout(() => setCopied((c) => (c === key ? null : c)), 1200); } catch { /* ignore */ }
  };
  return (
    <ToolCard
      area="delay" icon="timer" title="Delay times" desc="Click a value to copy it in milliseconds."
      aside={<NumField value={bpm} onChange={setBpm} unit="BPM" min={1} max={999} step={0.1} label="Tempo" />}
    >
      <table className="tool-table">
        <thead><tr><th>Note</th><th>Straight</th><th>Dotted</th><th>Triplet</th></tr></thead>
        <tbody>
          {NOTE_VALUES.map((nv) => (
            <tr key={nv.name} className={nv.name === '1/4' ? 'beat' : ''}>
              <td>{nv.name}</td>
              {[['s', 1], ['d', 1.5], ['t', 2 / 3]].map(([k, f]) => {
                const v = ms(beatMs * nv.mul * f);
                const key = nv.name + k;
                return (
                  <td key={k}>
                    <button type="button" className="tool-copy" onClick={() => copy(key, v)} title={v == null ? undefined : `Copy ${v.toFixed(1)}`}>
                      {copied === key ? 'Copied' : show(v)}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </ToolCard>
  );
}

// ───────────────────────────────────────────────────────────────
// Pitch shift → tempo (shared tempo)
// ───────────────────────────────────────────────────────────────
function PitchTempo({ bpm, setBpm }) {
  const [semi, setSemi] = useState(0);
  const s = Number(semi) || 0;
  const ratio = Math.pow(2, s / 12);
  const out = bpm * ratio;
  const step = (d) => setSemi((v) => Math.max(-24, Math.min(24, (Number(v) || 0) + d)));
  return (
    <ToolCard area="pitch" icon="arrows-v" title="Pitch shift → tempo" desc="Repitching without time-stretch changes the tempo too.">
      <div className="tool-row">
        <NumField value={bpm} onChange={setBpm} unit="BPM" min={1} step={0.1} label="Original tempo" />
        <div className="tool-stepper" role="group" aria-label="Semitones">
          <button type="button" onClick={() => step(-1)} aria-label="Down a semitone">−</button>
          <input type="number" value={semi} min={-24} max={24} onChange={(e) => setSemi(e.target.value === '' ? '' : Number(e.target.value))} aria-label="Semitones" />
          <button type="button" onClick={() => step(1)} aria-label="Up a semitone">+</button>
          <span>st</span>
        </div>
      </div>
      <div className="tool-result">
        <span className="tool-result-num">{fmtBpm(out)}</span>
        <span className="tool-result-unit">BPM</span>
      </div>
      <div className="tool-foot">
        {s === 0 ? 'Same tempo' : `${s > 0 ? '+' : ''}${s} semitone${Math.abs(s) === 1 ? '' : 's'} plays ${ratio > 1 ? 'faster' : 'slower'} by ×${ratio.toFixed(4)}`}
      </div>
      <div className="tool-nearby">
        <div className="cw-list-title">Nearby</div>
        <div className="tool-chips">
          {[-12, -2, -1, 1, 2, 12].map((d) => (
            <button key={d} type="button" className={`tool-chip ${s === d ? 'on' : ''}`} onClick={() => setSemi(d)} title={`${d > 0 ? '+' : ''}${d} semitones`}>
              {d > 0 ? '+' : '−'}{Math.abs(d)} st · {fmtBpm(bpm * Math.pow(2, d / 12))}
            </button>
          ))}
        </div>
      </div>
    </ToolCard>
  );
}

// ───────────────────────────────────────────────────────────────
// Note ↔ frequency (equal temperament, A4 = 440 Hz, C-1 = MIDI 0)
// ───────────────────────────────────────────────────────────────
const NOTE_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NOTE_LETTER_TO_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function noteToMidi(noteStr) {
  if (!noteStr) return null;
  const m = String(noteStr).trim().match(/^([A-Ga-g])([#b]?)(-?\d+)$/);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const accidental = m[2] === 'b' ? -1 : m[2] === '#' ? 1 : 0;
  const octave = parseInt(m[3], 10);
  const semi = NOTE_LETTER_TO_SEMITONE[letter];
  if (semi == null) return null;
  // MIDI 0 is C-1 in the common convention used by most DAWs.
  return (octave + 1) * 12 + semi + accidental;
}
function midiToNote(midi) {
  if (!Number.isFinite(midi)) return null;
  const m = Math.round(midi);
  const name = NOTE_NAMES_SHARP[((m % 12) + 12) % 12];
  const oct = Math.floor(m / 12) - 1;
  return `${name}${oct}`;
}
function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
function freqToMidi(freq) {
  if (freq <= 0) return null;
  return 69 + 12 * Math.log2(freq / 440);
}


function NoteFrequency() {
  const [noteInput, setNoteInput] = useState('A4');
  const [freqInput, setFreqInput] = useState('440');
  const [cents, setCents] = useState(0);
  const [midi, setMidi] = useState(69);
  const onNote = (val) => {
    setNoteInput(val);
    const m = noteToMidi(val);
    if (m != null) { setFreqInput(midiToFreq(m).toFixed(2)); setCents(0); setMidi(m); }
  };
  const onFreq = (val) => {
    setFreqInput(val);
    const f = parseFloat(val);
    if (Number.isFinite(f) && f > 0) {
      const m = freqToMidi(f);
      const r = Math.round(m);
      setNoteInput(midiToNote(r)); setCents(Math.round((m - r) * 100)); setMidi(r);
    }
  };
  return (
    <ToolCard area="note" icon="music" title="Note ↔ frequency" desc="Type either side.">
      <div className="tool-pair">
        <label className="tool-field"><span>Note</span><input type="text" value={noteInput} onChange={(e) => onNote(e.target.value)} placeholder="A4, Bb3, F#5" /></label>
        <span className="tool-pair-arrow" aria-hidden="true">⇄</span>
        <label className="tool-field"><span>Hz</span><input type="number" value={freqInput} min={1} step={0.01} onChange={(e) => onFreq(e.target.value)} /></label>
      </div>
      <div className="tool-foot">
        MIDI {midi}{cents !== 0 && <> · {cents > 0 ? '+' : ''}{cents}¢ from {noteInput}</>} · A4 = 440 Hz
      </div>
    </ToolCard>
  );
}

// ───────────────────────────────────────────────────────────────
// dB ↔ linear gain (amplitude: dB = 20·log10(x))
// ───────────────────────────────────────────────────────────────
function DbGain() {
  const [dbInput, setDbInput] = useState('0');
  const [linInput, setLinInput] = useState('1');
  const onDb = (val) => {
    setDbInput(val);
    const db = parseFloat(val);
    if (Number.isFinite(db)) { const lin = Math.pow(10, db / 20); setLinInput(lin >= 100 ? lin.toFixed(2) : lin.toFixed(4)); }
  };
  const onLin = (val) => {
    setLinInput(val);
    const lin = parseFloat(val);
    if (Number.isFinite(lin) && lin > 0) setDbInput((20 * Math.log10(lin)).toFixed(2));
    else if (lin === 0) setDbInput('-∞');
  };
  return (
    <ToolCard area="db" icon="activity" title="dB ↔ gain" desc="Amplitude, the way faders and plugin gain work.">
      <div className="tool-pair">
        <label className="tool-field"><span>dB</span><input type="text" value={dbInput} onChange={(e) => onDb(e.target.value)} /></label>
        <span className="tool-pair-arrow" aria-hidden="true">⇄</span>
        <label className="tool-field"><span>×</span><input type="text" value={linInput} onChange={(e) => onLin(e.target.value)} /></label>
      </div>
      <div className="tool-chips">
        {['-12', '-6', '-3', '0', '+3', '+6'].map((d) => (
          <button key={d} type="button" className={`tool-chip ${parseFloat(dbInput) === parseFloat(d) ? 'on' : ''}`} onClick={() => onDb(String(parseFloat(d)))}>{d} dB</button>
        ))}
      </div>
    </ToolCard>
  );
}

// ───────────────────────────────────────────────────────────────
// Camelot wheel
// Compatible partners of {N}{L}: {N}{other L} (relative major/minor),
// {N+1}{L} (a fifth up, energy up) and {N−1}{L} (a fifth down).
// ───────────────────────────────────────────────────────────────
const CAMELOT_MAP = {
  '1A':  'A♭ minor',  '1B':  'B major',
  '2A':  'E♭ minor',  '2B':  'F♯ major',
  '3A':  'B♭ minor',  '3B':  'D♭ major',
  '4A':  'F minor',   '4B':  'A♭ major',
  '5A':  'C minor',   '5B':  'E♭ major',
  '6A':  'G minor',   '6B':  'B♭ major',
  '7A':  'D minor',   '7B':  'F major',
  '8A':  'A minor',   '8B':  'C major',
  '9A':  'E minor',   '9B':  'G major',
  '10A': 'B minor',   '10B': 'D major',
  '11A': 'F♯ minor',  '11B': 'A major',
  '12A': 'C♯ minor',  '12B': 'E major',
};

function compatibleKeys(code) {
  if (!code) return new Set();
  const num = parseInt(code, 10);
  const letter = code.slice(-1);
  const otherLetter = letter === 'A' ? 'B' : 'A';
  const next = num === 12 ? 1 : num + 1;
  const prev = num === 1 ? 12 : num - 1;
  return new Set([`${num}${otherLetter}`, `${next}${letter}`, `${prev}${letter}`]);
}


function shortKey(name) {
  // "A♭ minor" → "A♭m", "B major" → "B"
  return name.replace(' minor', 'm').replace(' major', '');
}
function matchesFor(code) {
  if (!code) return [];
  const n = parseInt(code, 10);
  const l = code.slice(-1);
  const other = l === 'A' ? 'B' : 'A';
  const up = n === 12 ? 1 : n + 1;
  const down = n === 1 ? 12 : n - 1;
  return [
    { code: `${n}${other}`, why: l === 'A' ? 'Relative major · lifts the mood' : 'Relative minor · darkens the mood' },
    { code: `${up}${l}`, why: '+1 · a fifth up, energy up' },
    { code: `${down}${l}`, why: '−1 · a fifth down, energy down' },
  ];
}
const WHEEL = 300, C = WHEEL / 2;
const R_OUT = 146, R_MID = 103, R_IN = 62;
function pt(r, a) { return [C + r * Math.sin(a), C - r * Math.cos(a)]; }
function sector(r0, r1, a0, a1) {
  const [x0, y0] = pt(r1, a0), [x1, y1] = pt(r1, a1), [x2, y2] = pt(r0, a1), [x3, y3] = pt(r0, a0);
  return `M${x0},${y0} A${r1},${r1} 0 0 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 0 0 ${x3},${y3} Z`;
}

function CamelotWheel() {
  const [selected, setSelected] = useState('8A');
  const matches = useMemo(() => matchesFor(selected), [selected]);
  const compat = useMemo(() => new Set(matches.map((m) => m.code)), [matches]);
  const byName = useMemo(() => Object.entries(CAMELOT_MAP).sort((a, b) => a[1].localeCompare(b[1])), []);
  const cells = [];
  for (let n = 1; n <= 12; n++) {
    const mid = (n % 12) * (Math.PI / 6);
    const a0 = mid - Math.PI / 12 + 0.012, a1 = mid + Math.PI / 12 - 0.012;
    for (const [l, r0, r1] of [['B', R_MID + 1, R_OUT], ['A', R_IN, R_MID - 1]]) {
      const code = `${n}${l}`;
      const state = selected === code ? 'sel' : compat.has(code) ? 'match' : '';
      const [tx, ty] = pt((r0 + r1) / 2, mid);
      cells.push(
        <g key={code} className={`cw-cell ${l} ${state}`} onClick={() => setSelected(code)} role="button" aria-label={`${code} ${CAMELOT_MAP[code]}`}>
          <path d={sector(r0, r1, a0, a1)} />
          <text x={tx} y={ty - 4} className="cw-code">{code}</text>
          <text x={tx} y={ty + 9} className="cw-key">{shortKey(CAMELOT_MAP[code])}</text>
        </g>,
      );
    }
  }
  return (
    <ToolCard
      area="camelot" icon="sparkles" title="Camelot wheel" desc="Keys that mix well together. Pick yours."
      aside={(
        <div className="select-wrap">
          <select value={selected} onChange={(e) => setSelected(e.target.value)} aria-label="Key">
            {byName.map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
          </select>
        </div>
      )}
    >
      <div className="cw-wrap">
        <svg viewBox={`0 0 ${WHEEL} ${WHEEL}`} className="cw-svg" role="img" aria-label="Camelot wheel">
          {cells}
          <circle cx={C} cy={C} r={R_IN - 4} className="cw-hub" />
          <text x={C} y={C - 2} className="cw-hub-code">{selected}</text>
          <text x={C} y={C + 15} className="cw-hub-key">{CAMELOT_MAP[selected]}</text>
        </svg>
        <div className="cw-list">
          <div className="cw-list-title">Mixes well with</div>
          {matches.map((m) => (
            <button key={m.code} type="button" className="cw-match" onClick={() => setSelected(m.code)}>
              <span className="cw-match-code">{m.code}</span>
              <span className="cw-match-text">
                <strong>{CAMELOT_MAP[m.code]}</strong>
                <span>{m.why}</span>
              </span>
            </button>
          ))}
          <div className="tool-foot">Outer ring major (B), inner ring minor (A).</div>
        </div>
      </div>
    </ToolCard>
  );
}
