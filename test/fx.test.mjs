/* Which check-off effect a habit gets (fx.js themeFor). The drawing itself
   needs a browser; the choice is pure and tested here. */
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};
const { themeFor, burst, THEME_TINT } = await import('../js/fx.js');
const { DEFAULT_HABITS } = await import('../js/config.js');

console.log('\nEvery starter habit gets its own themed effect');
const want = { noAlcohol: 'blood', dumbbell: 'forge', spine: 'rune', moon: 'void', book: 'holy', utensils: 'feast', droplet: 'quench' };
DEFAULT_HABITS.forEach((h) => ok(`${h.name} -> ${want[h.icon]}`, themeFor(h) === want[h.icon], themeFor(h)));
ok('the seven starters use seven different effects', new Set(DEFAULT_HABITS.map(themeFor)).size === 7);

console.log('\nName first, icon as the fallback');
ok('snowflake icon -> frost', themeFor({ name: 'Frozen Hell', icon: 'snowflake' }) === 'frost');
ok('Frozen Hell with the WATER icon still gets frost (name wins)', themeFor({ name: 'Frozen Hell', icon: 'droplet' }) === 'frost');
ok('a cold plunge with the water icon gets frost', themeFor({ name: 'Cold plunge', icon: 'droplet' }) === 'frost');
ok('"Read 10 pages" with the book icon falls back to the icon -> holy', themeFor({ name: 'Read 10 pages', icon: 'book' }) === 'holy');
ok('"Interest payments" is not read as rest', themeFor({ name: 'Interest payments', icon: 'wallet' }) === 'gold');
ok('"Great posture" is not read as eat', themeFor({ name: 'Great posture', icon: 'wallet' }) === 'gold');
ok('"No drinking" -> blood, "Drink water" -> quench', themeFor({ name: 'No drinking' }) === 'blood' && themeFor({ name: 'Drink water' }) === 'quench');
ok('a cold plunge with a generic icon still gets frost', themeFor({ name: 'Cold plunge', icon: 'target' }) === 'frost');
ok('an old emoji icon resolves (🧊 -> frost)', themeFor({ name: 'x', icon: '', emoji: '🧊' }) === 'frost');
ok('skull -> soul', themeFor({ name: 'x', icon: 'skull' }) === 'soul');
ok('cross -> holy', themeFor({ name: 'x', icon: 'cross' }) === 'holy');
ok('unknown icon and name -> gold', themeFor({ name: 'Taxes', icon: 'wallet' }) === 'gold');
ok('no habit -> gold, no crash', themeFor(undefined) === 'gold');
ok('every theme has a row tint', ['forge','blood','rune','void','holy','feast','quench','frost','soul','fire','gold'].every((t) => THEME_TINT[t]));
ok('burst() outside a browser is a harmless no-op', (() => { try { burst('forge', null); return true; } catch { return false; } })());

console.log('\nThe 5-second freeze timeline');
{
  const { FREEZE_TL: tl, freezeFront, freezeEvents } = await import('../js/fx.js');
  ok('lasts exactly 5 seconds', tl.end === 5);
  ok('starts at the edges', freezeFront(0) === 0);
  ok('reaches the centre when the freeze-in ends', Math.abs(freezeFront(tl.inEnd - 1e-9) - 1) < 1e-6);
  ok('holds at the centre', freezeFront((tl.inEnd + tl.holdEnd) / 2) === 1);
  ok('is fully receded at 5 s', freezeFront(tl.end) === 0 && freezeFront(tl.end - 0.01) < 0.01);
  let mono = true; for (let t = 0; t < tl.inEnd; t += 0.05) if (freezeFront(t + 0.05) < freezeFront(t)) mono = false;
  ok('only advances while freezing in', mono);
  const ev = freezeEvents(tl);
  const { FREEZE_CUES } = await import('../js/freeze-cues.js');
  ok('the fractures are the cracks found in the recording', ev.length === FREEZE_CUES.length && ev.every((e, i) => e.t === FREEZE_CUES[i][0]));
  ok('every fracture lands inside the 5 s', ev.every((e) => e.t > 0 && e.t < tl.end));
  ok('fractures are in time order (screen and sound read the same list)', ev.every((e, i) => !i || ev[i - 1].t <= e.t));
  ok('the cracks on screen jump at least 10 times while the ice spreads', ev.filter((e) => e.t <= tl.inEnd).length >= 10);
  ok('cracks are still heard as it recedes', ev.some((e) => e.t > tl.holdEnd) && ev[ev.length - 1].t > 3.5);
  ok('each fracture carries the front it reveals', ev.every((e) => Math.abs(e.f - freezeFront(e.t, tl)) < 1e-9));

  const { arrivalField } = await import('../js/fx.js');
  const W = 390, H = 844, edgeMeans = () => {
    const at = arrivalField(W, H), m = (pts) => pts.reduce((s, [x, y]) => s + at(x, y), 0) / pts.length;
    const along = (n, f) => Array.from({ length: n }, (_, i) => f((i + 0.5) / n));
    const inset = 60;
    return [m(along(20, (k) => [inset, k * H])), m(along(20, (k) => [W - inset, k * H])),
      m(along(20, (k) => [k * W, inset])), m(along(20, (k) => [k * W, H - inset]))];
  };
  let uneven = 0;
  for (let i = 0; i < 20; i++) { const e = edgeMeans(); if (Math.max(...e) - Math.min(...e) > 0.05) uneven++; }
  ok('the ice does not come in evenly from every edge (most runs)', uneven >= 14);
  const at = arrivalField(W, H);
  let lo = 1, hi = 0;
  for (let x = 0; x <= W; x += 13) for (let y = 0; y <= H; y += 13) { const v = at(x, y); lo = Math.min(lo, v); hi = Math.max(hi, v); }
  ok('edges freeze first and the last point freezes near the end of the spread', lo === 0 && hi > 0.75 && hi < 1.4);
}

console.log('\nSound');
const sfx = await import('../js/sfx.js');
ok('every visual effect has its own sound', Object.keys(THEME_TINT).every((t) => sfx.SOUND_THEMES.includes(t)));
sfx.setSoundLevel(0.5); ok('the level takes Quiet (0.5)', sfx.soundLevel() === 0.5);
sfx.setSoundLevel(7); ok('an out-of-range level is clamped', sfx.soundLevel() === 1);
sfx.setSoundLevel('junk'); ok('a junk level falls back to on', sfx.soundLevel() === 1);
ok('play() outside a browser is a harmless no-op', (() => { try { sfx.play('forge'); return true; } catch { return false; } })());
const { readFileSync, statSync } = await import('node:fs');
const swSrc = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
for (const f of ['freeze.mp3', 'frost.mp3']) {
  const u = new URL('../assets/sfx/' + f, import.meta.url);
  let size = 0; try { size = statSync(u).size; } catch {}
  ok(`the ${f} recording ships and is small (${(size / 1024).toFixed(0)} KB)`, size > 5000 && size < 120000);
  ok(`${f} is cached for offline use`, swSrc.includes(`'./assets/sfx/${f}'`));
}
ok('the crack cues are cached for offline use', swSrc.includes("'./js/freeze-cues.js'"));
const { DEFAULTS } = await import('../js/config.js');
ok('sound is on by default', DEFAULTS.soundFx === 1);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
