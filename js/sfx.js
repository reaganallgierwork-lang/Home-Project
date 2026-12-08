/* ============================================================================
   SFX — the sound under each check-off effect (fx.js).
   ----------------------------------------------------------------------------
   Every sound is synthesised live with the Web Audio API: oscillators, noise
   and filters, no audio files. So there is nothing to download, nothing to
   cache, it works offline, and the page's content-security policy needs no
   change. Each one is under about 1.3 seconds and pitched to sit under the
   visual rather than over it.

     forge   an anvil strike: inharmonic metal partials ringing out over a
             hammer thud
     blood   a wet splatter of drops, then a small clean chime (the gold)
     rune    six stone tones climbing, one per vertebra rune, with an echo
     void    a deep breath of dark air sinking into a low drone
     holy    a held major chord with a bell on top
     feast   a fire roar with crackle and a low growl
     quench  per cup: a water drop, then the hiss of steam off the embers;
             the goal cup adds a low gold bell
     frost   ice freezing: a snap and boom, then a run of fine crackles as
             it spreads, lake-ice chirps and a frosty hiss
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
  if (!ac) wire(new AC());
  if (ac.state === 'suspended') ac.resume();
  return ac;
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
  /* Freezing ice: the snap of the first fracture and a low boom through the
     sheet, then a dense run of tiny crackles that quickens as the ice
     spreads and thins as it sets, a few short "pew" chirps (the sound of a
     frozen lake settling), and a faint frosty hiss underneath. */
  frost(t, s) {
    noise(t, { type: 'highpass', freq: 3000, peak: 0.3 * s, att: 0.001, dec: 0.035 });     // the snap
    tone(t, 95, { peak: 0.16 * s, att: 0.002, dec: 0.18, glide: 60 });                      // boom
    /* the crackle: grains bunch up (the ice spreading), then space out (setting) */
    let at = t + 0.02;
    for (let i = 0; i < 34; i++) {
      const k = i / 33;
      const gap = 0.013 + 0.034 * Math.pow(Math.abs(k - 0.35) / 0.65, 1.6) + rnd(0, 0.018);
      at += gap;
      const pop = Math.random() < 0.22;                                                       // a few deeper pops
      noise(at, {
        type: 'bandpass', freq: pop ? rnd(700, 1600) : rnd(2400, 7500), q: pop ? 2.5 : rnd(3, 8),
        peak: rnd(0.06, 0.2) * s * (1 - 0.55 * k), att: 0.001, dec: pop ? rnd(0.01, 0.022) : rnd(0.003, 0.009),
      });
    }
    for (let i = 0; i < 3; i++) {                                                           // "pew" chirps
      const c = t + 0.1 + i * rnd(0.14, 0.24);
      tone(c, rnd(3200, 4200), { peak: 0.03 * s, att: 0.002, dec: rnd(0.06, 0.1), glide: rnd(380, 650) });
    }
    noise(t + 0.03, { type: 'bandpass', freq: 8000, q: 1.5, peak: 0.009 * s, att: 0.05, dec: 0.5 }); // frost hiss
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

/* Level trims, measured: the noise-built sounds (splatter, fire, ice, steam)
   render about 10 dB quieter than the tonal ones at the same settings, so
   each is lifted to sit within a few dB of the anvil. Values from rendering
   every sound offline with measure(). */
const TRIM = { blood: 2.5, feast: 2.4, frost: 3.6, fire: 2.0, gold: 1.5, soul: 1.2, quench: 1.6 };

function run(theme, t, s, full) {
  const trim = ac.createGain();
  trim.gain.value = TRIM[theme] || 1;
  trim.connect(master);
  const bus = master;
  master = trim;                       // everything this sound builds goes through its trim
  try { (SFX[theme] || SFX.gold)(t, s, full); } finally { master = bus; }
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
