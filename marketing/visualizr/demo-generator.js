// Generates the Visualizr demo track 'Afterhours' (124 BPM melodic techno) with the Web Audio API.
// Rendered once and shipped as afterhours-demo.m4a; kept here so it can be changed and re-rendered.
// Needs rng() from visualizr's index.html.
// ---------- demo track (synthesised in the browser) ----------
async function makeDemo() {
  // "Afterhours": 124 BPM melodic techno in A minor, built from scratch in the browser.
  const sr = 44100, B = 60 / 124, BAR = B * 4, bars = 24, dur = Math.ceil(bars * BAR + 1.5);
  const ctx = new OfflineAudioContext(2, sr * dur, sr);
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  // master: gentle saturation, glue compression
  const sat = ctx.createWaveShaper(); { const n = 2048, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(1.4 * x) / Math.tanh(1.4); } sat.curve = c; }
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.15; comp.knee.value = 8;
  const out = ctx.createGain(); out.gain.value = 0.82;
  const bus = ctx.createGain(); bus.gain.value = 0.7; bus.connect(sat); sat.connect(comp); comp.connect(out); out.connect(ctx.destination);
  const noise = ctx.createBuffer(1, sr * 2, sr); { const d = noise.getChannelData(0), r = rng(3); for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1; }
  // dark plate reverb
  const verb = ctx.createConvolver(); { const L = Math.floor(sr * 3.2), ir = ctx.createBuffer(2, L, sr); for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c), r = rng(17 + c); let lp = 0; for (let i = 0; i < L; i++) { lp += ((r() * 2 - 1) - lp) * (0.35 - 0.25 * i / L); d[i] = lp * Math.pow(1 - i / L, 2.6); } } verb.buffer = ir; }
  const verbIn = ctx.createGain(); verbIn.gain.value = 1; const verbOut = ctx.createGain(); verbOut.gain.value = 0.32; verbIn.connect(verb); verb.connect(verbOut); verbOut.connect(bus);
  // stereo dotted-eighth delay
  const dIn = ctx.createGain(); const dl = ctx.createDelay(2), dr = ctx.createDelay(2); dl.delayTime.value = B * 0.75; dr.delayTime.value = B * 1.5;
  const dfb = ctx.createGain(); dfb.gain.value = 0.38; const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2600; const dhp = ctx.createBiquadFilter(); dhp.type = 'highpass'; dhp.frequency.value = 300;
  const pl = ctx.createStereoPanner(); pl.pan.value = -0.7; const pr = ctx.createStereoPanner(); pr.pan.value = 0.7; const dOut = ctx.createGain(); dOut.gain.value = 0.34;
  dIn.connect(dhp); dhp.connect(dl); dl.connect(dlp); dlp.connect(dfb); dfb.connect(dl); dlp.connect(pl); dhp.connect(dr); dr.connect(pr); pl.connect(dOut); pr.connect(dOut); dOut.connect(bus); dOut.connect(verbIn);
  // ducking bus for everything that pumps with the kick
  const duck = ctx.createGain(); duck.connect(bus);
  const on = (bar) => ({
    kick: (bar >= 0 && bar < 8) || (bar >= 10 && bar < 22),
    hat: bar >= 2 && bar < 22,
    shaker: bar >= 0 && bar < 23,
    clap: (bar >= 4 && bar < 8) || (bar >= 10 && bar < 21),
    bass: (bar >= 4 && bar < 8) || (bar >= 10 && bar < 22),
    lead: bar >= 8 && bar < 20,
    ride: bar >= 14 && bar < 20,
  });
  // chords every two bars: Am9 / Fmaj9 / Dm9 / Em7(add11), rootless mid voicings
  const CH = [[60, 64, 67, 71], [57, 60, 64, 67], [57, 60, 64, 65], [55, 59, 62, 64]];
  const ROOT = [33, 29, 26, 28];
  const chordAt = (bar) => Math.floor(bar / 2) % 4;
  // pad: detuned saws, slow filter movement that opens through the breakdown
  const padF = ctx.createBiquadFilter(); padF.type = 'lowpass'; padF.Q.value = 1.2;
  const t = (b) => b * BAR;
  padF.frequency.setValueAtTime(380, 0); padF.frequency.exponentialRampToValueAtTime(900, t(8)); padF.frequency.exponentialRampToValueAtTime(3800, t(10)); padF.frequency.setValueAtTime(1900, t(10)); padF.frequency.exponentialRampToValueAtTime(2600, t(18)); padF.frequency.exponentialRampToValueAtTime(500, t(24));
  const padG = ctx.createGain(); padG.gain.value = 0.9; padF.connect(padG); padG.connect(duck); padG.connect(verbIn);
  for (let b = 0; b < bars; b += 2) {
    const t0 = t(b), t1 = t(b + 2), ch = CH[chordAt(b)];
    ch.forEach((m, i) => [-11, 9].forEach((det, j) => {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz(m); o.detune.value = det + (i % 2 ? 3 : -3);
      const p = ctx.createStereoPanner(); p.pan.value = (j ? 0.45 : -0.45) * (i % 2 ? -1 : 1);
      const g = ctx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.028, t0 + 0.6); g.gain.setValueAtTime(0.028, t1 - 0.2); g.gain.linearRampToValueAtTime(0, t1 + 0.25);
      o.connect(g); g.connect(p); p.connect(padF); o.start(t0); o.stop(t1 + 0.3);
    }));
  }
  for (let bar = 0; bar < bars; bar++) {
    const S = on(bar), t0 = t(bar), root = ROOT[chordAt(bar)];
    for (let beat = 0; beat < 4; beat++) {
      const tb = t0 + beat * B;
      if (S.kick) {
        duck.gain.setValueAtTime(0.25, tb); duck.gain.setTargetAtTime(1, tb + 0.02, 0.09);
        const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.setValueAtTime(130, tb); o.frequency.exponentialRampToValueAtTime(46, tb + 0.09);
        g.gain.setValueAtTime(1.05, tb); g.gain.setTargetAtTime(0, tb + 0.06, 0.11); o.connect(g); g.connect(bus); o.start(tb); o.stop(tb + 0.7);
        const c = ctx.createBufferSource(); c.buffer = noise; const cf = ctx.createBiquadFilter(); cf.type = 'highpass'; cf.frequency.value = 3000; const cg = ctx.createGain(); cg.gain.setValueAtTime(0.22, tb); cg.gain.exponentialRampToValueAtTime(0.001, tb + 0.012);
        c.connect(cf); cf.connect(cg); cg.connect(bus); c.start(tb, (beat * 0.13) % 1.5); c.stop(tb + 0.02);
      } else { duck.gain.setValueAtTime(1, tb); }
      if (S.clap && beat % 2 === 1) {
        const c = ctx.createBufferSource(); c.buffer = noise; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.9;
        const g = ctx.createGain(); [0, 0.011, 0.023].forEach((o) => { g.gain.setValueAtTime(0.5, tb + o); g.gain.exponentialRampToValueAtTime(0.06, tb + o + 0.009); });
        g.gain.setValueAtTime(0.32, tb + 0.034); g.gain.exponentialRampToValueAtTime(0.001, tb + 0.2);
        const send = ctx.createGain(); send.gain.value = 0.5;
        c.connect(bp); bp.connect(g); g.connect(bus); g.connect(send); send.connect(verbIn); c.start(tb, 0.3 + bar * 0.01); c.stop(tb + 0.25);
      }
      if (S.hat) {
        const th = tb + B / 2, c = ctx.createBufferSource(); c.buffer = noise; const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 8500;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.13, th); g.gain.exponentialRampToValueAtTime(0.001, th + 0.2);
        const p = ctx.createStereoPanner(); p.pan.value = 0.2; c.connect(hp); hp.connect(g); g.connect(p); p.connect(bus); c.start(th, 0.6 + beat * 0.07); c.stop(th + 0.22);
      }
      if (S.ride) {
        const c = ctx.createBufferSource(); c.buffer = noise; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 6500; bp.Q.value = 3;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.05, tb); g.gain.exponentialRampToValueAtTime(0.001, tb + 0.45);
        const p = ctx.createStereoPanner(); p.pan.value = -0.35; c.connect(bp); bp.connect(g); g.connect(p); p.connect(bus); c.start(tb, 1.1); c.stop(tb + 0.5);
      }
      for (let s = 0; s < 4; s++) {
        const ts = tb + s * B / 4;
        if (S.shaker) {
          const vel = [0.035, 0.06, 0.045, 0.07][s] * (bar < 2 ? 0.6 : 1);
          const c = ctx.createBufferSource(); c.buffer = noise; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 11000; bp.Q.value = 1.4;
          const g = ctx.createGain(); g.gain.setValueAtTime(vel, ts); g.gain.exponentialRampToValueAtTime(0.0008, ts + 0.04);
          const p = ctx.createStereoPanner(); p.pan.value = s % 2 ? -0.25 : 0.25; c.connect(bp); bp.connect(g); g.connect(p); p.connect(bus); c.start(ts, (bar * 16 + beat * 4 + s) % 37 * 0.04); c.stop(ts + 0.05);
        }
        if (S.bass && s > 0) {
          const note = root + 12 + (beat === 3 && s === 3 ? 7 : 0);
          const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz(note);
          const sub = ctx.createOscillator(); sub.type = 'sine'; sub.frequency.value = hz(note - 12);
          const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 5; const peak = 500 + (s === 2 ? 900 : 350) + (bar >= 14 ? 500 : 0);
          lp.frequency.setValueAtTime(peak, ts); lp.frequency.exponentialRampToValueAtTime(140, ts + 0.11);
          const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, ts); g.gain.linearRampToValueAtTime(0.3, ts + 0.004); g.gain.exponentialRampToValueAtTime(0.001, ts + B / 4 * 0.95);
          const sg = ctx.createGain(); sg.gain.value = 0.55;
          o.connect(lp); lp.connect(g); sub.connect(sg); sg.connect(g); g.connect(duck);
          o.start(ts); o.stop(ts + B / 4); sub.start(ts); sub.stop(ts + B / 4);
        }
      }
    }
    // lead: a two-bar call and answer from A minor pentatonic, into the delay
    if (S.lead) {
      const phrase = bar % 2 === 0
        ? [[0, 76, 2], [3, 74, 2], [6, 72, 3], [10, 69, 2], [14, 72, 2]]
        : [[2, 69, 2], [6, 72, 2], [8, 74, 5], [13, 76, 3]];
      const lift = bar >= 12 && bar < 20 && bar % 4 === 3 ? 12 : 0;
      phrase.forEach(([pos, m, len]) => {
        const ts = t0 + pos * B / 4, dl = len * B / 4 + 0.05, f = hz(m + lift);
        const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = f; o1.detune.value = -6;
        const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f * 2;
        const o3 = ctx.createOscillator(); o3.type = 'sawtooth'; o3.frequency.value = f; o3.detune.value = 7;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 4;
        const open = bar < 10 ? 1800 + (bar - 8) * 600 : 3400;
        lp.frequency.setValueAtTime(open, ts); lp.frequency.exponentialRampToValueAtTime(420, ts + dl);
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, ts); g.gain.linearRampToValueAtTime(0.085, ts + 0.006); g.gain.exponentialRampToValueAtTime(0.001, ts + dl + 0.15);
        const g2 = ctx.createGain(); g2.gain.value = 0.35;
        o1.connect(lp); o3.connect(lp); o2.connect(g2); g2.connect(lp); lp.connect(g); g.connect(duck); g.connect(dIn); g.connect(verbIn);
        [o1, o2, o3].forEach((o) => { o.start(ts); o.stop(ts + dl + 0.2); });
      });
    }
  }
  // riser through the breakdown, then a crash and sub drop on the one
  { const t0 = t(8), t1 = t(10), c = ctx.createBufferSource(); c.buffer = noise; c.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.5; bp.frequency.setValueAtTime(350, t0); bp.frequency.exponentialRampToValueAtTime(9000, t1);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.22, t1 - 0.05); g.gain.linearRampToValueAtTime(0, t1);
    c.connect(bp); bp.connect(g); g.connect(bus); g.connect(verbIn); c.start(t0); c.stop(t1); }
  [t(10), t(18)].forEach((tc) => {
    const c = ctx.createBufferSource(); c.buffer = noise; c.loop = true; const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 4500;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.2, tc); g.gain.exponentialRampToValueAtTime(0.001, tc + 2.6);
    c.connect(hp); hp.connect(g); g.connect(bus); g.connect(verbIn); c.start(tc); c.stop(tc + 2.7);
  });
  { const tc = t(10), o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.setValueAtTime(90, tc); o.frequency.exponentialRampToValueAtTime(32, tc + 1.2);
    g.gain.setValueAtTime(0.55, tc); g.gain.exponentialRampToValueAtTime(0.001, tc + 1.4); o.connect(g); g.connect(bus); o.start(tc); o.stop(tc + 1.5); }
  out.gain.setValueAtTime(0.82, t(22)); out.gain.linearRampToValueAtTime(0, dur - 0.2);
  return ctx.startRendering();
}

