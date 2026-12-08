/* ============================================================================
   SFX — the sound under each check-off effect (fx.js).
   ----------------------------------------------------------------------------
   Most sounds are synthesised live with the Web Audio API (oscillators,
   noise and filters). The ice is the exception: synthesised ice cracks
   sounded like lasers, so Frozen Hell plays real recordings of ice
   (assets/sfx/freeze.mp3 and frost.mp3, cut from two CC0 Freesound
   recordings — see js/freeze-cues.js), falling back to the synthesised
   version until they have loaded. They are cached by the service worker,
   so it all still works offline. Each short sound is under about 1.3
   seconds and pitched to sit under the visual rather than over it.

     forge   an anvil strike: inharmonic metal partials ringing out over a
             hammer thud
     blood   a wet splatter of drops, then a small clean chime (the gold)
     rune    six stone tones climbing, one per vertebra rune, with an echo
     void    a deep breath of dark air sinking into a low drone
     holy    a held major chord with a bell on top
     feast   a fire roar with crackle and a low growl
     quench  per cup: a water drop, then the hiss of steam off the embers;
             the goal cup adds a low gold bell
     frost   recorded ice: a deep lake-ice fracture and crackle (frost.mp3).
             A full check-off gets the 5-second freeze instead (playFreeze,
             freeze.mp3): lake ice fracturing and crackling, synced to the
             screen icing over — the cracks on screen jump on the cracks in
             the recording
     soul    a ghostly wail sliding down, with breath
     fire    a bigger fire roar
     gold    two bright coin chimes

   Volume comes from Settings (On / Quiet / Off). Browsers only allow sound
   to start from a tap, and every call here comes from one, so the audio
   context is created and resumed lazily on the first check-off. On an
   iPhone, the ring/silent switch mutes it, like other app sounds.
   ========================================================================== */

let ac = null, master = null, noiseBuf = null;
let level = 1;          // 0 off, 0.5 quiet, 1 on

/** Set from the saved setting: 0, 0.5 or 1. */
export function setSoundLevel(v) {
  level = Number.isFinite(+v) ? Math.max(0, Math.min(1, +v)) : 1;
  if (master) master.gain.value = 0.7 * level;
}
export function soundLevel() { return level; }

function ctx() {
  if (typeof window === 'undefined') return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!ac) { wire(new AC()); decoding = decodeSamples(ac); }
  if (ac.state === 'suspended') ac.resume();
  return ac;
}

/* ---------- recorded samples ----------
   Fetched a moment after the page loads (about 80 KB, then cached by the
   service worker) and decoded when the first check-off creates the audio
   context. Until then the synthesised versions stand in. */
const SAMPLE_URLS = { freeze: 'assets/sfx/freeze.mp3', frost: 'assets/sfx/frost.mp3' };
const samples = {};           // name -> AudioBuffer, once decoded
let fetched = null;           // name -> Promise<ArrayBuffer|null>
let decoding = null;          // Promise, settles when decoding is done (or failed)

function prefetch() {
  if (fetched || typeof window === 'undefined' || typeof fetch !== 'function') return;
  fetched = {};
  for (const [n, url] of Object.entries(SAMPLE_URLS)) {
    fetched[n] = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
  }
}
if (typeof window !== 'undefined') setTimeout(prefetch, 1500);

function decodeSamples(context) {
  prefetch();
  if (!fetched) return Promise.resolve();
  return Promise.all(Object.entries(fetched).map(([n, p]) => p
    .then((ab) => ab && new Promise((res, rej) => {
      /* the callback form too: older Safari has no promise here */
      const r = context.decodeAudioData(ab.slice(0), res, rej);
      if (r && r.then) r.then(res, rej);
    }))
    .then((b) => { if (b) samples[n] = b; })
    .catch(() => {})));
}

/** Play a decoded sample through `dest`, from `offset` seconds in. */
function playSample(name, t, gain, dest = master, offset = 0) {
  const src = ac.createBufferSource(); src.buffer = samples[name];
  const g = ac.createGain(); g.gain.value = gain;
  src.connect(g).connect(dest);
  src.start(t, Math.max(0, offset));
  return src;
}

/* The output chain, on whichever context (a live one, or an offline one
   when measuring). A gentle bus compressor keeps quick repeated taps (cups
   of water) from summing into clipping. */
function wire(context) {
  ac = context;
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 4;
  comp.attack.value = 0.003; comp.release.value = 0.2;
  master = ac.createGain();
  master.gain.value = 0.7 * level;
  master.connect(comp).connect(ac.destination);
  const len = ac.sampleRate * 1.5;
  noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
}

/** Render one sound offline and report its peak, loudness and length —
    used to check the set is balanced. Browser only. */
export async function measure(theme, opts = {}) {
  const live = [ac, master, noiseBuf];
  const off = new OfflineAudioContext(1, 44100 * 2, 44100);
  wire(off);
  run(theme, 0.005, Math.max(0.35, Math.min(1.15, opts.scale || 1)), !!opts.full);
  const buf = await off.startRendering();
  [ac, master, noiseBuf] = live;
  const d = buf.getChannelData(0);
  if (opts.raw) return Array.from(d);
  let peak = 0, sum = 0, lastLoud = 0;
  for (let i = 0; i < d.length; i++) {
    const v = Math.abs(d[i]);
    if (!Number.isFinite(v)) return { bad: true };
    if (v > peak) peak = v;
    sum += v * v;
    if (v > 0.003) lastLoud = i;
  }
  return { peak: +peak.toFixed(3), rmsDb: +(10 * Math.log10(sum / d.length)).toFixed(1), seconds: +(lastLoud / 44100).toFixed(2) };
}

const rnd = (a, b) => a + Math.random() * (b - a);

/* ---------- building blocks ---------- */

/** An envelope gain: fast attack to `peak`, exponential fall over `dec`. */
function env(t0, peak, att, dec, dest = master) {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + att);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + att + dec);
  g.connect(dest);
  return g;
}

/** A tone. `glide` bends the pitch to that frequency over the decay. */
function tone(t0, freq, { type = 'sine', peak = 0.2, att = 0.004, dec = 0.5, glide, dest, detune = 0 } = {}) {
  const o = ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (glide) o.frequency.exponentialRampToValueAtTime(glide, t0 + att + dec);
  o.detune.value = detune;
  o.connect(env(t0, peak, att, dec, dest));
  o.start(t0);
  o.stop(t0 + att + dec + 0.05);
  return o;
}

/** Filtered noise. `sweep` moves the filter to that frequency over the decay. */
function noise(t0, { type = 'bandpass', freq = 1000, q = 1, peak = 0.2, att = 0.004, dec = 0.3, sweep, dest } = {}) {
  const s = ac.createBufferSource();
  s.buffer = noiseBuf;
  const f = ac.createBiquadFilter();
  f.type = type; f.frequency.setValueAtTime(freq, t0); f.Q.value = q;
  if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t0 + att + dec);
  s.connect(f).connect(env(t0, peak, att, dec, dest));
  s.start(t0, rnd(0, 0.5));
  s.stop(t0 + att + dec + 0.05);
}

/** A metal/glass ring: inharmonic partials, each decaying at its own rate. */
function bell(t0, f0, ratios, { peak = 0.12, dec = 1, type = 'sine', dest } = {}) {
  ratios.forEach((r, i) => tone(t0, f0 * r, { type, peak: peak / (1 + i * 0.6), dec: dec / (1 + i * 0.35), dest }));
}

/** A short feedback echo, for the rune column. */
function echo(time = 0.13, fb = 0.32) {
  const d = ac.createDelay(1);
  d.delayTime.value = time;
  const g = ac.createGain(); g.gain.value = fb;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200;
  d.connect(lp).connect(g).connect(d);
  lp.connect(master);
  const input = ac.createGain();
  input.connect(master); input.connect(d);
  if (typeof setTimeout === 'function' && !(ac instanceof (globalThis.OfflineAudioContext || Object))) {
    setTimeout(() => { try { input.disconnect(); d.disconnect(); } catch { /* gone */ } }, 2500);
  }
  return input;
}

/* ---------- the sounds ---------- */

const SFX = {
  forge(t, s) {
    noise(t, { type: 'highpass', freq: 2500, peak: 0.35 * s, dec: 0.05 });          // hammer contact
    tone(t, 110, { peak: 0.35 * s, dec: 0.16, glide: 55 });                           // thud
    bell(t, rnd(590, 640), [1, 2.76, 5.4, 8.93], { peak: 0.2 * s, dec: 0.9 + 0.3 * s }); // the anvil ring
  },
  blood(t, s) {
    tone(t, 140, { peak: 0.22 * s, dec: 0.12, glide: 70 });
    for (let i = 0; i < 7; i++) {
      noise(t + i * rnd(0.022, 0.05), { freq: rnd(500, 1300), q: 3, peak: rnd(0.12, 0.22) * s, dec: rnd(0.04, 0.09) });
    }
    bell(t + 0.22, 1568, [1, 2.0], { peak: 0.05 * s, dec: 0.6 });
  },
  rune(t, s) {
    const e = echo();
    [196, 233, 262, 294, 349, 392].forEach((f, i) => {
      tone(t + i * 0.06, f, { type: 'triangle', peak: 0.09 * s, att: 0.01, dec: 0.35, dest: e });
      tone(t + i * 0.06, f * 2, { peak: 0.03 * s, att: 0.01, dec: 0.25, dest: e });
    });
    tone(t, 65, { peak: 0.14 * s, att: 0.02, dec: 0.6 });
  },
  void(t, s) {
    noise(t, { type: 'lowpass', freq: 900, sweep: 180, q: 0.7, peak: 0.25 * s, att: 0.12, dec: 0.9 });
    tone(t, 82, { peak: 0.2 * s, att: 0.08, dec: 1.0, glide: 49 });
    tone(t + 0.1, 1760, { peak: 0.015 * s, att: 0.1, dec: 0.7, detune: 8 });
  },
  holy(t, s) {
    [293.7, 370, 440, 587.3].forEach((f, i) => {
      tone(t, f, { type: 'triangle', peak: 0.07 * s, att: 0.07 + i * 0.015, dec: 1.2 });
      tone(t, f, { peak: 0.04 * s, att: 0.09, dec: 1.2, detune: 7 });
    });
    bell(t, 1174.7, [1, 2.0, 3.0], { peak: 0.08 * s, dec: 1.1 });
  },
  feast(t, s, big = 1) {
    noise(t, { type: 'lowpass', freq: 350, sweep: 2600 * big, q: 0.9, peak: 0.3 * s, att: 0.05, dec: 0.55 * big });
    const growl = ac.createBiquadFilter(); growl.type = 'lowpass'; growl.frequency.value = 380; growl.connect(master);
    tone(t, 78, { type: 'sawtooth', peak: 0.16 * s, att: 0.03, dec: 0.4, glide: 58, dest: growl });
    for (let i = 0; i < 9; i++) {
      noise(t + rnd(0.04, 0.5), { type: 'highpass', freq: 3000, peak: rnd(0.05, 0.12) * s, dec: 0.015 });
    }
  },
  quench(t, s, full) {
    tone(t, 520, { peak: 0.18, att: 0.003, dec: 0.07, glide: 1500 });                 // the drop
    noise(t + 0.2, { type: 'highpass', freq: 3800, peak: (full ? 0.15 : 0.14), att: 0.015, dec: full ? 0.6 : 0.38 }); // steam hiss
    for (let i = 0; i < 4; i++) {
      noise(t + 0.22 + rnd(0, 0.25), { type: 'highpass', freq: 2200, peak: 0.05, dec: 0.012 });   // dying embers
    }
    if (full) bell(t + 0.3, 392, [1, 2.76, 5.4], { peak: 0.08, dec: 1.1 });
  },
  /* Freezing ice, short form (a counter tap, or a second check while the
     big freeze is still running): a dull fracture and boom, then a slow,
     low run of crackles. No high chirps. */
  frost(t, s) {
    iceCrack(t, 1.1 * s, true);
    tone(t, 70, { peak: 0.2 * s, att: 0.003, dec: 0.45, glide: 38 });
    let at = t + 0.05;
    for (let i = 0; i < 16; i++) {
      at += rnd(0.03, 0.07) * (1 + i / 12);
      iceCrack(at, rnd(0.45, 0.9) * s * (1 - i / 22));
    }
  },
  soul(t, s) {
    const o = tone(t, 440, { type: 'triangle', peak: 0.1 * s, att: 0.12, dec: 1.0, glide: 300 });
    const lfo = ac.createOscillator(); const lg = ac.createGain();
    lfo.frequency.value = 6; lg.gain.value = 12;
    lfo.connect(lg).connect(o.frequency);
    lfo.start(t); lfo.stop(t + 1.2);
    noise(t, { type: 'bandpass', freq: 700, q: 1.2, peak: 0.08 * s, att: 0.15, dec: 0.8 });
    tone(t + 0.05, 55, { peak: 0.14 * s, att: 0.02, dec: 0.45 });
  },
  fire(t, s) { SFX.feast(t, s * 1.1, 1.3); },
  gold(t, s) {
    bell(t, 1318.5, [1, 2.4], { peak: 0.09 * s, dec: 0.5 });
    bell(t + 0.08, 1975.5, [1, 2.4], { peak: 0.08 * s, dec: 0.6 });
  },
};


/* ---------- the freeze: ice taking the whole screen ----------
   One crack of ice: a short burst of low-mid noise through a resonant
   filter, sometimes doubled, sometimes with a deeper body. Deliberately
   below ~2.5 kHz — the high, thin ticks read as lasers, not ice. */
function iceCrack(t0, amp = 1, heavy = false) {
  const f = heavy ? rnd(260, 520) : rnd(380, 1500);
  noise(t0, { type: 'bandpass', freq: f, q: rnd(2.5, 5), peak: 0.22 * amp, att: 0.001, dec: rnd(0.014, 0.034) });
  noise(t0, { type: 'lowpass', freq: 2200, q: 0.7, peak: 0.07 * amp, att: 0.001, dec: 0.008 });   // the edge of the snap
  if (heavy || Math.random() < 0.3) tone(t0, rnd(95, 150), { peak: 0.1 * amp, att: 0.002, dec: rnd(0.05, 0.1), glide: 55 });
  if (Math.random() < 0.35) {                                                                       // a splinter right behind it
    noise(t0 + rnd(0.012, 0.03), { type: 'bandpass', freq: f * rnd(0.8, 1.4), q: 4, peak: 0.11 * amp, att: 0.001, dec: 0.014 });
  }
}

/** A creak of ice under strain: a slow pulse train through a narrow
    resonance, sliding up — the stick-slip of a sheet bending. */
function creak(t0, dur, amp, from = 34, to = 58) {
  const o = ac.createOscillator();
  o.type = 'square';
  o.frequency.setValueAtTime(from, t0);
  o.frequency.linearRampToValueAtTime(to, t0 + dur);
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = rnd(650, 900); bp.Q.value = 7;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(amp, t0 + dur * 0.3);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(bp).connect(g).connect(master);
  o.start(t0); o.stop(t0 + dur + 0.05);
}

/** A held layer with a hand-drawn gain curve: [[time, gain], ...]. */
function swell(src, points) {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, points[0][0]);
  points.slice(1).forEach(([tt, v]) => g.gain.linearRampToValueAtTime(Math.max(0.0001, v), tt));
  src.connect(g).connect(master);
  return g;
}

/**
 * The 5-second freeze, scheduled against the SAME timeline the screen
 * effect uses (fx.js freeze()): `tl` gives the phase times and `events` the
 * exact moments the ice fractures on screen, each with a strength.
 */
function freezeSound(t, tl, events) {
  const { inEnd, holdEnd, end } = tl;
  /* the first fracture: a deep impact */
  iceCrack(t, 1.4, true);
  tone(t, 62, { peak: 0.3, att: 0.004, dec: 0.9, glide: 34 });
  noise(t, { type: 'lowpass', freq: 260, q: 0.8, peak: 0.2, att: 0.004, dec: 0.5 });

  /* the ominous bed: two detuned low saws and dark wind, swelling with the
     ice and draining away as it recedes */
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 2;
  lp.frequency.setValueAtTime(90, t);
  lp.frequency.linearRampToValueAtTime(240, t + inEnd);
  lp.frequency.linearRampToValueAtTime(80, t + end);
  [41, 41.7, 61.8].forEach((f, i) => {
    const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
    o.connect(lp); o.start(t); o.stop(t + end + 0.1);
    if (i === 2) o.detune.value = 4;
  });
  swell(lp, [[t, 0], [t + inEnd, 0.1], [t + holdEnd, 0.09], [t + end - 0.15, 0.0001]]);
  const wind = ac.createBufferSource(); wind.buffer = noiseBuf; wind.loop = true;
  /* kept low (a rumble, not a hiss) so it never masks the cracks */
  const wf = ac.createBiquadFilter(); wf.type = 'lowpass'; wf.Q.value = 0.7;
  wf.frequency.setValueAtTime(180, t);
  wf.frequency.linearRampToValueAtTime(380, t + inEnd);
  wf.frequency.linearRampToValueAtTime(140, t + end);
  wind.connect(wf);
  swell(wf, [[t, 0], [t + inEnd, 0.09], [t + holdEnd, 0.08], [t + end - 0.1, 0.0001]]);
  wind.start(t); wind.stop(t + end + 0.1);

  /* the sheet straining: creaks while it spreads, one as it lets go */
  creak(t + inEnd * 0.28, 0.45, 0.07, 30, 52);
  creak(t + inEnd * 0.62, 0.55, 0.08, 36, 60);
  creak(t + inEnd * 0.93, 0.5, 0.07, 28, 44);
  creak(t + holdEnd + 0.45, 0.7, 0.06, 44, 26);

  /* every fracture on screen, cracked at the same instant */
  events.forEach((e) => iceCrack(t + e.t, e.a, e.heavy));

  /* the last of it settling */
  tone(t + end - 0.55, 55, { peak: 0.12, att: 0.01, dec: 0.45, glide: 40 });
}

/* Measured: at 1.0 the freeze sits about 6 dB over a single check-off —
   a bigger moment, not a blast. */
const FREEZE_TRIM = 1.0;
/* Gains for the recordings (both files are normalised to a -1 dB peak),
   measured to land at the same loudness as the synthesised versions they
   replace. frost.mp3 goes through the frost TRIM as well. */
const FREEZE_FILE = 0.29, FROST_FILE = 0.04;

function synthFreeze(tl, events) {
  const trim = ac.createGain(); trim.gain.value = FREEZE_TRIM; trim.connect(master);
  const bus = master; master = trim;
  try { freezeSound(ac.currentTime + 0.01, tl, events); } finally { master = bus; }
}

/** Play the freeze. Returns false (and plays nothing) when sound is off. */
export function playFreeze(tl, events) {
  if (level <= 0) return false;
  try {
    if (!ctx()) return false;
    if (samples.freeze) { playSample('freeze', ac.currentTime + 0.01, FREEZE_FILE); return true; }
    /* the very first check-off of a visit: the recording is still being
       decoded (tens of milliseconds). Start it as soon as it is ready, that
       far in, so it stays locked to the screen; if it never arrives, the
       synthesised freeze plays instead. */
    const asked = performance.now();
    (decoding || Promise.resolve()).then(() => {
      const late = (performance.now() - asked) / 1000;
      if (samples.freeze && late < tl.end - 0.5) playSample('freeze', ac.currentTime + 0.005, FREEZE_FILE, master, late);
      else if (late < 0.5) synthFreeze(tl, events);
    });
    return true;
  } catch { return false; }
}

/** Offline render of the recorded freeze (decoded already), as measureFreeze. */
export async function measureFreezeFile() {
  if (ctx()) await decoding;
  if (!samples.freeze) return { missing: true };
  const live = [ac, master, noiseBuf];
  const off = new OfflineAudioContext(1, Math.ceil(44100 * 5.6), 44100);
  wire(off);
  playSample('freeze', 0.01, FREEZE_FILE);
  const buf = await off.startRendering();
  [ac, master, noiseBuf] = live;
  const d = buf.getChannelData(0);
  let peak = 0, sum = 0;
  const sec = new Array(6).fill(0);
  for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; sum += v * v; sec[Math.floor(i / 44100)] += v * v; }
  return { peak: +peak.toFixed(3), rmsDb: +(10 * Math.log10(sum / d.length)).toFixed(1),
    perSecondDb: sec.map((x) => +(10 * Math.log10(x / 44100 + 1e-12)).toFixed(1)) };
}

/** Wait for the recordings (measurement only). */
export async function samplesReady() { if (ctx()) await decoding; return Object.keys(samples); }

/** Offline render of the freeze, for checking its level and length. */
export async function measureFreeze(tl, events, raw = false) {
  const live = [ac, master, noiseBuf];
  const off = new OfflineAudioContext(1, Math.ceil(44100 * (tl.end + 0.6)), 44100);
  wire(off);
  const trim = ac.createGain(); trim.gain.value = FREEZE_TRIM; trim.connect(master);
  const bus = master; master = trim;
  freezeSound(0.01, tl, events);
  master = bus;
  const buf = await off.startRendering();
  [ac, master, noiseBuf] = live;
  const d = buf.getChannelData(0);
  if (raw) return Array.from(d);
  let peak = 0, sum = 0;
  const sec = new Array(Math.ceil(tl.end + 0.6)).fill(0);
  for (let i = 0; i < d.length; i++) {
    const v = Math.abs(d[i]); if (v > peak) peak = v; sum += v * v;
    sec[Math.floor(i / 44100)] += v * v;
  }
  return {
    peak: +peak.toFixed(3), rmsDb: +(10 * Math.log10(sum / d.length)).toFixed(1),
    perSecondDb: sec.map((x) => +(10 * Math.log10(x / 44100 + 1e-12)).toFixed(1)),
  };
}

/* Level trims, measured: the noise-built sounds (splatter, fire, ice, steam)
   render about 10 dB quieter than the tonal ones at the same settings, so
   each is lifted to sit within a few dB of the anvil. Values from rendering
   every sound offline with measure(). */
const TRIM = { blood: 2.5, feast: 2.4, frost: 2.2, fire: 2.0, gold: 1.5, soul: 1.2, quench: 1.6 };

function run(theme, t, s, full) {
  const trim = ac.createGain();
  trim.gain.value = TRIM[theme] || 1;
  trim.connect(master);
  const bus = master;
  master = trim;                       // everything this sound builds goes through its trim
  try {
    if (theme === 'frost' && samples.frost) playSample('frost', t, FROST_FILE * s, trim);
    else (SFX[theme] || SFX.gold)(t, s, full);
  } finally { master = bus; }
}

/**
 * Play the sound for a theme. opts.scale (0.45-1.1) sets its weight, the same
 * number the visual uses; opts.full marks the cup that meets a water goal.
 */
export function play(theme, opts = {}) {
  if (level <= 0) return;
  try {
    if (!ctx()) return;
    const s = Math.max(0.35, Math.min(1.15, opts.scale || 1));
    run(theme, ac.currentTime + 0.005, s, !!opts.full);
  } catch { /* sound is garnish: never let it break a check-off */ }
}

export const SOUND_THEMES = Object.keys(SFX);
