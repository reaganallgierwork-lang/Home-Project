/* ============================================================================
   FX — the burst that goes off when you check something off.
   ----------------------------------------------------------------------------
   One fixed, full-screen canvas that never takes a tap (pointer-events: none),
   drawn only while something is alive on it, then cleared and idle. Every
   effect is anchored on the control you pressed, sized to roughly the habit
   row (about 70-110 px of reach) and done inside about a second, so it lands
   as a reward without covering the list.

   The effect is chosen by what the habit IS, from its name first and its
   icon second:

     forge   training        anvil strike: white-hot flash, sparks thrown up
                             and falling under gravity, a gold shockwave
     blood   no alcohol      blood purged: dark drops flung out and falling,
                             then gold motes rising clean out of it
     rune    spine / core    a column of vertebra runes lighting bottom to top
     void    sleep           dark smoke rolling up, pale motes drifting
     holy    scripture/faith light rays turning out from a halo, small gold
                             crosses rising
     feast   protein / food  a mouthful of flame licking upward into smoke
     quench  water           per cup: drops fall onto embers and burst into
                             steam with a hiss of dying sparks
     frost   cold exposure   ice shards cracked outward, a crystalline ring,
                             cold mist
     soul    skull           pale wisps rising, swaying, through a blood ring
     fire    flame           a column of fire
     gold    anything else   gold sparks and a rune ring

   Reduced motion: no particles at all, just a single soft ring.
   ========================================================================== */

import { resolveIcon } from './icons.js';
import { play } from './sfx.js';

/* ---------- which effect a habit gets ---------- */

const BY_ICON = {
  dumbbell: 'forge', run: 'forge', zap: 'forge', trophy: 'forge', award: 'forge',
  noAlcohol: 'blood', heart: 'blood',
  spine: 'rune', ruler: 'rune', anchor: 'rune',
  moon: 'void', clock: 'void',
  book: 'holy', cross: 'holy', sun: 'holy', feather: 'holy', note: 'holy',
  utensils: 'feast', coffee: 'feast', pill: 'feast', leaf: 'feast',
  droplet: 'quench',
  snowflake: 'frost',
  skull: 'soul', brain: 'soul', phoneOff: 'soul', cameraOff: 'soul',
  flame: 'fire', mountain: 'fire',
};
const BY_NAME = [
  /* Word boundaries on the short words, so "rest" doesn't fire on "interest"
     or "eat" on "great". Order matters: the first match wins. */
  [/cold|\bice\b|ice bath|frozen|frost|plunge|cryo/i, 'frost'],
  [/water|hydrat|quench/i, 'quench'],
  [/sleep|\brest\b|\bbed\b|bedtime/i, 'void'],
  [/bible|pray|scripture|\bwrit\b|holy|church|faith|vigil|devotion/i, 'holy'],
  [/alcohol|drink|sober|clean blood|\bvice/i, 'blood'],
  [/protein|food|calor|meal|feed|\beat\b|ration|\bfast\b|beast/i, 'feast'],
  [/train|lift|gym|workout|drill|\brun\b|running|cardio|\bwar\b/i, 'forge'],
  [/spine|mcgill|core|\bback\b|mobility|stretch/i, 'rune'],
  [/sauna|fire|heat/i, 'fire'],
];

/** The effect name for a habit. The NAME wins when it clearly says what the
    habit is — names here are themed and deliberate, while an icon is often
    a near miss (a cold plunge given the water drop, say). The icon decides
    only when the name says nothing recognisable. */
export function themeFor(h) {
  if (!h) return 'gold';
  const name = String(h.name || '');
  for (const [re, t] of BY_NAME) if (re.test(name)) return t;
  const key = resolveIcon(h.icon) || resolveIcon(h.emoji);
  if (key && BY_ICON[key]) return BY_ICON[key];
  return 'gold';
}

/* The colour each theme flashes the row with, as "r,g,b". */
export const THEME_TINT = {
  forge: '255,170,70', blood: '200,40,32', rune: '242,200,119', void: '150,130,190',
  holy: '255,226,150', feast: '255,130,40', quench: '170,210,240', frost: '190,225,255',
  soul: '220,212,196', fire: '255,120,40', gold: '242,200,119',
};

/* ---------- the canvas ---------- */

let cv = null, ctx = null, dpr = 1, raf = 0, last = 0;
const parts = [];
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function ensure() {
  if (cv) return;
  cv = document.createElement('canvas');
  cv.id = 'fx';
  cv.setAttribute('aria-hidden', 'true');
  document.body.appendChild(cv);
  ctx = cv.getContext('2d');
  size();
  addEventListener('resize', size);
}
function size() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(innerWidth * dpr);
  cv.height = Math.round(innerHeight * dpr);
}

const rnd = (a, b) => a + Math.random() * (b - a);
const lerp = (a, b, t) => a + (b - a) * t;
/* colour stops as [r,g,b] — mixed along a particle's life */
function mix(stops, t) {
  const n = stops.length - 1;
  const i = Math.min(n - 1, Math.floor(t * n));
  const k = t * n - i;
  const a = stops[i], b = stops[i + 1];
  return `${Math.round(lerp(a[0], b[0], k))},${Math.round(lerp(a[1], b[1], k))},${Math.round(lerp(a[2], b[2], k))}`;
}

function add(p) {
  parts.push({
    x: 0, y: 0, vx: 0, vy: 0, g: 0, drag: 0, life: 1, age: 0, delay: 0,
    r: 3, rot: 0, vr: 0, glow: true, alpha: 1, ...p,
  });
}

function loop(t) {
  const dt = Math.min(0.05, (t - (last || t)) / 1000);
  last = t;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (p.delay > 0) { p.delay -= dt; continue; }
    p.age += dt;
    if (p.age >= p.life) {
      parts.splice(i, 1);
      if (p.onEnd) p.onEnd(p);
      continue;
    }
    p.vx *= 1 - p.drag * dt;
    p.vy = p.vy * (1 - p.drag * dt) + p.g * dt;
    p.x += p.vx * dt + (p.sway ? Math.cos(p.age * 7 + p.ph) * p.sway * 7 * dt : 0);
    p.y += p.vy * dt;
    p.rot += p.vr * dt;
    draw(p, p.age / p.life);
  }
  if (parts.length) raf = requestAnimationFrame(loop);
  else { raf = 0; last = 0; ctx.clearRect(0, 0, innerWidth, innerHeight); }
}

function draw(p, t) {
  const fade = p.fade ? p.fade(t) : (1 - t);
  const a = Math.max(0, fade * p.alpha);
  if (a <= 0.003) return;
  const col = p.stops ? mix(p.stops, t) : p.c;
  ctx.globalCompositeOperation = p.glow ? 'lighter' : 'source-over';
  switch (p.k) {
    case 'spark': {           /* a streak along its velocity */
      const len = Math.max(2, Math.hypot(p.vx, p.vy) * (p.tail || 0.028));
      const ang = Math.atan2(p.vy, p.vx);
      ctx.strokeStyle = `rgba(${col},${a})`;
      ctx.lineWidth = p.r;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - Math.cos(ang) * len, p.y - Math.sin(ang) * len);
      ctx.stroke();
      break;
    }
    case 'dot': {             /* a soft glowing point */
      const r = p.r * (p.grow ? lerp(1, p.grow, t) : 1);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(${col},${a})`);
      g.addColorStop(0.4, `rgba(${col},${a * 0.55})`);
      g.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      break;
    }
    case 'drop': {            /* a solid droplet, stretched by its speed */
      const sp = Math.hypot(p.vx, p.vy);
      const ang = Math.atan2(p.vy, p.vx);
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(ang);
      ctx.fillStyle = `rgba(${col},${a})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, p.r * (1 + Math.min(1.6, sp / 380)), p.r, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255,235,225,${a * 0.35})`;
      ctx.beginPath(); ctx.arc(p.r * 0.35, -p.r * 0.35, p.r * 0.32, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      break;
    }
    case 'ring': {            /* an expanding shockwave */
      const e = 1 - Math.pow(1 - t, 3);
      const r = lerp(p.r0, p.r1, e);
      ctx.strokeStyle = `rgba(${col},${a})`;
      ctx.lineWidth = lerp(p.w || 3, 0.6, t);
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke();
      if (p.spikes) {         /* frost: crystal spikes standing off the ring */
        ctx.lineWidth = 1.2;
        for (let i = 0; i < p.spikes; i++) {
          const an = (i / p.spikes) * Math.PI * 2 + p.rot;
          const s = r * 0.22;
          ctx.beginPath();
          ctx.moveTo(p.x + Math.cos(an) * r, p.y + Math.sin(an) * r);
          ctx.lineTo(p.x + Math.cos(an) * (r + s), p.y + Math.sin(an) * (r + s));
          ctx.stroke();
        }
      }
      break;
    }
    case 'ray': {             /* a light beam out of the centre */
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      const L = p.len * Math.min(1, t * 3.5);
      const g = ctx.createLinearGradient(0, 0, L, 0);
      g.addColorStop(0, `rgba(${col},${a})`);
      g.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(p.r0 || 10, -1); ctx.lineTo(L, -p.r); ctx.lineTo(L, p.r); ctx.lineTo(p.r0 || 10, 1);
      ctx.closePath(); ctx.fill();
      ctx.restore();
      break;
    }
    case 'shard': {           /* a spinning sliver of ice */
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = `rgba(${col},${a * 0.55})`;
      ctx.strokeStyle = `rgba(255,255,255,${a})`;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-p.r * 1.8, 0); ctx.lineTo(0, -p.r * 0.5); ctx.lineTo(p.r * 1.8, 0); ctx.lineTo(0, p.r * 0.5);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.restore();
      break;
    }
    case 'smoke': {           /* a soft puff that swells as it fades */
      const r = lerp(p.r, p.r * (p.grow || 2.4), t);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(${col},${a})`);
      g.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      break;
    }
    case 'glyph': {           /* a small rune: diamond, cross or bar */
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.shadowColor = `rgba(${col},${a})`; ctx.shadowBlur = 8;
      ctx.fillStyle = `rgba(${col},${a})`;
      const s = p.r;
      if (p.shape === 'cross') {
        ctx.fillRect(-s * 0.18, -s, s * 0.36, s * 2);
        ctx.fillRect(-s * 0.7, -s * 0.45, s * 1.4, s * 0.34);
      } else if (p.shape === 'bar') {
        ctx.beginPath();
        ctx.moveTo(-s * 1.6, 0); ctx.lineTo(-s * 0.4, -s * 0.5); ctx.lineTo(s * 0.4, -s * 0.5);
        ctx.lineTo(s * 1.6, 0); ctx.lineTo(s * 0.4, s * 0.5); ctx.lineTo(-s * 0.4, s * 0.5);
        ctx.closePath(); ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(0, -s); ctx.lineTo(s * 0.6, 0); ctx.lineTo(0, s); ctx.lineTo(-s * 0.6, 0);
        ctx.closePath(); ctx.fill();
      }
      ctx.restore();
      break;
    }
    default: break;
  }
}

function start() {
  if (!raf) { last = 0; raf = requestAnimationFrame(loop); }
}

/* ---------- shared pieces ---------- */

const C = {
  hot: [[255, 250, 225], [255, 196, 96], [214, 92, 30], [90, 30, 12]],
  gold: [[255, 244, 200], [242, 200, 119], [176, 116, 40]],
  blood: [[214, 52, 40], [150, 20, 18], [70, 8, 8]],
  flame: [[255, 236, 160], [255, 150, 50], [200, 60, 20], [60, 30, 24]],
};

function ring(x, y, c, r0, r1, life, extra = {}) {
  add({ k: 'ring', x, y, c, r0, r1, life, w: 2.6, ...extra });
}
function flash(x, y, c, r, life = 0.22) {
  add({ k: 'dot', x, y, c, r, life, grow: 1.5, fade: (t) => 1 - t });
}
function motes(x, y, n, stops, spread = 36, extra = {}) {
  for (let i = 0; i < n; i++) {
    add({
      k: 'dot', x: x + rnd(-spread, spread), y: y + rnd(-10, 14),
      vx: rnd(-14, 14), vy: rnd(-70, -30), r: rnd(2.6, 4.6), life: rnd(0.7, 1.15),
      stops, delay: rnd(0.05, 0.25), fade: (t) => Math.sin(Math.PI * Math.min(1, t * 1.1)), ...extra,
    });
  }
}

/* ---------- the effects ---------- */

const FX = {
  forge(x, y, s) {
    flash(x, y, '255,240,200', 34 * s);
    ring(x, y, '242,200,119', 14, 78 * s, 0.5, { w: 3 });
    for (let i = 0; i < Math.round(34 * s); i++) {
      const an = -Math.PI / 2 + rnd(-1.35, 1.35);
      const sp = rnd(220, 520) * s;
      add({ k: 'spark', x, y, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, g: 950, drag: 0.6,
        r: rnd(1.2, 2.2), life: rnd(0.45, 0.9), stops: C.hot });
    }
    motes(x, y, Math.round(6 * s), C.hot, 20);
  },

  blood(x, y, s) {
    ring(x, y, '190,36,28', 12, 70 * s, 0.55, { w: 3.2, glow: false });
    for (let i = 0; i < Math.round(18 * s); i++) {
      const an = rnd(0, Math.PI * 2);
      const sp = rnd(120, 300) * s;
      add({ k: 'drop', x, y, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp - 90, g: 760, drag: 0.8,
        r: rnd(2.2, 4.4), life: rnd(0.5, 0.85), stops: C.blood, glow: false });
    }
    /* what's left once it's purged: gold, rising */
    motes(x, y, Math.round(12 * s), C.gold, 30);
  },

  rune(x, y, s) {
    ring(x, y, '242,200,119', 10, 64 * s, 0.6);
    const n = 6;
    for (let i = 0; i < n; i++) {
      add({ k: 'glyph', shape: 'bar', x, y: y + 22 - i * 13 * s, vy: -26, r: 5.2 - i * 0.35,
        c: i % 2 ? '255,226,160' : '242,200,119', life: 0.75, delay: i * 0.06, glow: true,
        fade: (t) => (t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8) });
    }
    motes(x, y, Math.round(10 * s), C.gold, 26);
  },

  void(x, y, s) {
    ring(x, y, '150,130,190', 10, 58 * s, 0.7, { w: 2 });
    for (let i = 0; i < Math.round(8 * s); i++) {
      add({ k: 'smoke', x: x + rnd(-18, 18), y: y + rnd(-6, 8), vx: rnd(-18, 18), vy: rnd(-55, -25),
        r: rnd(12, 20), grow: 2.4, life: rnd(0.9, 1.3), c: '44,32,60', alpha: 0.55, glow: false });
    }
    motes(x, y, Math.round(11 * s), [[230, 226, 255], [180, 170, 220], [120, 110, 170]], 34,
      { fade: (t) => Math.abs(Math.sin(t * 9)) * (1 - t) });
  },

  holy(x, y, s) {
    flash(x, y, '255,236,190', 30 * s, 0.35);
    const n = 12, base = rnd(0, Math.PI);
    for (let i = 0; i < n; i++) {
      add({ k: 'ray', x, y, rot: base + (i / n) * Math.PI * 2, vr: 0.5, len: (i % 2 ? 62 : 92) * s,
        r: i % 2 ? 2.2 : 3.4, r0: 14, c: '255,222,150', life: 0.9, fade: (t) => (1 - t) * 0.9 });
    }
    ring(x, y, '255,230,170', 16, 48 * s, 0.7, { w: 2 });
    ring(x, y, '242,200,119', 16, 76 * s, 0.85, { w: 1.4, delay: 0.08 });
    for (let i = 0; i < Math.round(7 * s); i++) {
      add({ k: 'glyph', shape: 'cross', x: x + rnd(-30, 30), y: y + rnd(-4, 10), vy: rnd(-60, -34),
        r: rnd(4, 5.5), c: '255,232,170', life: rnd(0.8, 1.1), delay: rnd(0.08, 0.3),
        fade: (t) => Math.sin(Math.PI * t) });
    }
  },

  feast(x, y, s) {
    ring(x, y, '255,140,50', 12, 62 * s, 0.5);
    for (let i = 0; i < Math.round(24 * s); i++) {
      add({ k: 'dot', x: x + rnd(-14, 14), y: y + rnd(-2, 10), vx: rnd(-26, 26), vy: rnd(-280, -140) * s,
        drag: 0.8, r: rnd(7, 13), grow: 0.3, life: rnd(0.45, 0.8), stops: C.flame, delay: rnd(0, 0.12) });
    }
    for (let i = 0; i < 4; i++) {
      add({ k: 'smoke', x: x + rnd(-10, 10), y: y - 30, vx: rnd(-10, 10), vy: rnd(-50, -30), r: 10,
        life: 0.9, delay: 0.25, c: '50,36,30', alpha: 0.45, glow: false });
    }
    for (let i = 0; i < 8; i++) {
      const an = -Math.PI / 2 + rnd(-0.9, 0.9);
      add({ k: 'spark', x, y, vx: Math.cos(an) * 260, vy: Math.sin(an) * 260, g: 600, r: 1.3,
        life: rnd(0.4, 0.7), stops: C.hot });
    }
  },

  /* One cup: drops fall onto the embers and flash into steam. `full` is the
     cup that meets the goal — the fire is out, so it lands a little bigger. */
  quench(x, y, s, full) {
    const k = full ? 1.6 : 1.2;
    const drops = full ? 8 : 6;
    for (let i = 0; i < drops; i++) {
      const dx = rnd(-16, 16) * k;
      add({ k: 'drop', x: x + dx, y: y - rnd(46, 70), vx: 0, vy: rnd(90, 160), g: 1500,
        r: rnd(3, 4.2), life: 0.2 + rnd(0, 0.06), delay: i * 0.035, c: '170,212,242', glow: false,
        fade: () => 0.95,
        onEnd: (p) => hiss(p.x, y, k) });
    }
    if (full) ring(x, y, '242,200,119', 16, 84, 0.7, { w: 2.6, delay: 0.25 });
  },

  frost(x, y, s) {
    flash(x, y, '225,242,255', 30 * s, 0.25);
    ring(x, y, '200,230,255', 12, 70 * s, 0.75, { w: 2.2, spikes: 12, rot: rnd(0, 1) });
    for (let i = 0; i < Math.round(16 * s); i++) {
      const an = rnd(0, Math.PI * 2);
      const sp = rnd(160, 330) * s;
      add({ k: 'shard', x, y, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, drag: 4, g: 60,
        rot: an, vr: rnd(-6, 6), r: rnd(3, 5.5), life: rnd(0.6, 0.95), c: '170,215,245', glow: false });
    }
    for (let i = 0; i < 5; i++) {
      add({ k: 'smoke', x: x + rnd(-24, 24), y: y + rnd(-8, 8), vx: rnd(-14, 14), vy: rnd(-20, 8), r: 14,
        life: 1, c: '210,230,245', alpha: 0.28, glow: false });
    }
  },

  soul(x, y, s) {
    ring(x, y, '190,36,28', 12, 64 * s, 0.6, { w: 2.6 });
    for (let i = 0; i < Math.round(9 * s); i++) {
      const ph = rnd(0, 6);
      add({ k: 'dot', x: x + rnd(-22, 22), y: y + rnd(-6, 8), vy: rnd(-130, -80), r: rnd(7, 11), grow: 0.35,
        life: rnd(0.8, 1.15), c: '232,224,206', alpha: 0.9, delay: rnd(0, 0.2),
        fade: (t) => Math.sin(Math.PI * t), ph, sway: 12 });
    }
    for (let i = 0; i < 2; i++) {
      add({ k: 'dot', x: x + (i ? 7 : -7), y: y - 4, r: 5, c: '230,40,30', life: 0.6, delay: 0.05,
        fade: (t) => Math.sin(Math.PI * t) });
    }
  },

  fire(x, y, s) {
    FX.feast(x, y, s * 1.15);
    flash(x, y, '255,200,120', 26 * s);
  },

  gold(x, y, s) {
    ring(x, y, '242,200,119', 12, 70 * s, 0.55);
    for (let i = 0; i < Math.round(22 * s); i++) {
      const an = rnd(0, Math.PI * 2);
      const sp = rnd(140, 320) * s;
      add({ k: 'spark', x, y, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, g: 300, drag: 1.6,
        r: rnd(1.2, 2), life: rnd(0.45, 0.8), stops: C.gold });
    }
    motes(x, y, Math.round(8 * s), C.gold, 26);
  },
};

/* Water on embers: steam rising, a few blue splashes, the sparks dying. */
function hiss(x, y, k) {
  for (let i = 0; i < Math.round(4 * k); i++) {
    add({ k: 'smoke', x: x + rnd(-10, 10), y, vx: rnd(-20, 20), vy: rnd(-90, -50), r: rnd(8, 12), grow: 3,
      life: rnd(0.75, 1.05), c: '226,220,208', alpha: 0.36, glow: false });
  }
  for (let i = 0; i < 4; i++) {
    const an = -Math.PI / 2 + rnd(-1.2, 1.2);
    add({ k: 'drop', x, y, vx: Math.cos(an) * rnd(70, 140), vy: Math.sin(an) * rnd(70, 140), g: 700,
      r: rnd(1.1, 1.8), life: 0.4, c: '170,212,242', glow: false });
  }
  for (let i = 0; i < Math.round(3 * k); i++) {
    const an = -Math.PI / 2 + rnd(-1.4, 1.4);
    add({ k: 'spark', x, y, vx: Math.cos(an) * 160, vy: Math.sin(an) * 160, g: 500, r: 1.3,
      life: rnd(0.25, 0.45), stops: [[255, 190, 100], [190, 70, 24], [50, 30, 24]] });
  }
  ring(x, y, '170,212,242', 6, 34 * k, 0.45, { w: 2, glow: false });
}

/* ---------- the public calls ---------- */

/**
 * Fire a theme's burst at the centre of `target` (an element or a DOMRect).
 * Read the rect BEFORE re-rendering — the element may be replaced.
 * opts.scale shrinks or grows it (0.6 for a workout set tick);
 * opts.full marks the cup that meets a water goal.
 */
export function burst(theme, target, opts = {}) {
  if (typeof document === 'undefined' || !target) return;
  const r = target.getBoundingClientRect ? target.getBoundingClientRect() : target;
  if (!r || !r.width) return;
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  ensure();
  /* The sound goes off with it, Reduce Motion or not — that setting is about
     movement, and sound has its own switch in Settings. */
  play(theme, opts);
  if (reduced()) {
    ring(x, y, THEME_TINT[theme] || THEME_TINT.gold, 14, 44, 0.5, { w: 2 });
  } else {
    (FX[theme] || FX.gold)(x, y, opts.scale || 1, !!opts.full);
  }
  start();
}

/** Flash the habit row a theme's colour, after the re-render has put it back. */
export function glowRow(row, theme) {
  if (!row) return;
  row.style.setProperty('--fx-tint', THEME_TINT[theme] || THEME_TINT.gold);
  row.classList.remove('fx-glow');
  void row.offsetWidth; // restart the animation if it's already running
  row.classList.add('fx-glow');
  setTimeout(() => row.classList.remove('fx-glow'), 900);
}
