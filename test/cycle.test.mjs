/* Covers the two things that actually have to be right in the private
   tracker: the crypto round-trips correctly and rejects a wrong passcode
   (this is the whole security boundary — if this is broken, nothing else
   about the feature matters), and the phase math produces sane, honestly
   hedged predictions from nothing but logged period-start dates. UI/DOM
   flows (setup, unlock, the main sheet) are Playwright-verified instead,
   same split as the rest of this test suite. */

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const mem = {};
globalThis.localStorage = {
  getItem: (k) => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = v; },
};

const store = await import('../js/store.js');
const cycle = await import('../js/cycle.js');

console.log('\n1. Encryption round-trips, and only with the right passcode');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-06-02', '2026-06-30'] };
  const vault = await cycle.encryptData('correct horse battery staple', data);

  ok('vault has the expected opaque shape', typeof vault.salt === 'string' && typeof vault.iv === 'string' && typeof vault.ciphertext === 'string');
  ok('nothing in the vault is plaintext-readable', !JSON.stringify(vault).includes('2026-06'));

  const decoded = await cycle.decryptData('correct horse battery staple', vault);
  ok('the right passcode decrypts back to the original data', JSON.stringify(decoded) === JSON.stringify(data));

  const wrong = await cycle.decryptData('wrong guess', vault);
  ok('a wrong passcode returns null, not a crash or garbage', wrong === null);

  const tampered = { ...vault, ciphertext: vault.ciphertext.slice(0, -4) + 'abcd' };
  const tamperedResult = await cycle.decryptData('correct horse battery staple', tampered);
  ok('a tampered ciphertext fails to decrypt (GCM auth tag catches it)', tamperedResult === null);
}

console.log('\n2. Every encryption uses a fresh salt and IV');
{
  const data = cycle.defaultData();
  const v1 = await cycle.encryptData('same passcode', data);
  const v2 = await cycle.encryptData('same passcode', data);
  ok('salts differ between calls', v1.salt !== v2.salt);
  ok('IVs differ between calls', v1.iv !== v2.iv);
  ok('so ciphertexts differ too, even for identical plaintext', v1.ciphertext !== v2.ciphertext);
}

console.log('\n3. store.js treats the vault as opaque and validates it strictly');
{
  const data = cycle.defaultData();
  const vault = await cycle.encryptData('a passcode', data);
  mem['habitforge.v1'] = JSON.stringify({
    version: 1, settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [], log: {}, seen: [], cycleVault: vault,
  });
  const blob = new Blob([mem['habitforge.v1']]);
  blob.text = async () => mem['habitforge.v1'];
  const restored = await store.importBackup(blob);
  ok('a well-formed vault survives a backup round-trip intact', restored.cycleVault?.ciphertext === vault.ciphertext);
  const stillDecodes = await cycle.decryptData('a passcode', restored.cycleVault);
  ok('and still decrypts after passing through normalise()', JSON.stringify(stillDecodes) === JSON.stringify(data));

  const hostile = {
    version: 1, settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] }, habits: [], log: {}, seen: [],
    cycleVault: { salt: '<script>alert(1)</script>', iv: 'not-base64!!', ciphertext: 'also bad', iterations: 5 },
  };
  const hostileBlob = new Blob([JSON.stringify(hostile)]);
  hostileBlob.text = async () => JSON.stringify(hostile);
  const cleaned = await store.importBackup(hostileBlob);
  ok('a hostile/malformed vault is dropped to null rather than trusted', cleaned.cycleVault === null);

  const oversized = {
    version: 1, settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] }, habits: [], log: {}, seen: [],
    cycleVault: { salt: 'YWJj', iv: 'YWJj', ciphertext: 'A'.repeat(500_000), iterations: 300000 },
  };
  const oversizedBlob = new Blob([JSON.stringify(oversized)]);
  oversizedBlob.text = async () => JSON.stringify(oversized);
  const cappedResult = await store.importBackup(oversizedBlob);
  ok('an oversized ciphertext is capped, not stored unbounded', cappedResult.cycleVault.ciphertext.length <= 200_000);
}

console.log('\n4. Phase math: no data logged yet');
{
  const data = cycle.defaultData();
  const p = cycle.computePhase(data, '2026-08-19');
  ok('reports unknown rather than guessing with nothing logged', p.known === false);
}

console.log('\n5. Phase math: a textbook 28-day cycle, freshly logged');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'] };
  const day1 = cycle.computePhase(data, '2026-08-01');
  ok('day 1 is menstrual', day1.phase === 'menstrual');
  ok('confidence is low with only one cycle logged', day1.confidence === 'low');

  // ovulation = cycleLen(28) - luteal(14) = day 14; fertile window day 9-15,
  // so day 7 (past the 5-day period, before the fertile window opens) is
  // the one clean follicular-only day in a 28-day cycle.
  const day7 = cycle.computePhase(data, '2026-08-07');
  ok('day 7 (past the period, before the fertile window) is follicular', day7.phase === 'follicular');

  const day14 = cycle.computePhase(data, '2026-08-14');
  ok('the estimated ovulation day falls inside the fertile window', day14.phase === 'fertile');

  const day25 = cycle.computePhase(data, '2026-08-25');
  ok('day 25 (cycleLen-5 through end) is late luteal', day25.phase === 'lateLuteal');

  const day18 = cycle.computePhase(data, '2026-08-18');
  ok('a day that is neither near ovulation nor near the next period is plain luteal', day18.phase === 'luteal');
}

console.log('\n6. Phase math: running long is flagged, not silently ignored');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'] };
  const onTime = cycle.computePhase(data, '2026-08-28');
  ok('right at the average cycle length is not yet flagged overdue', onTime.overdue === false);
  const late = cycle.computePhase(data, '2026-09-05');
  ok('several days past the average cycle length IS flagged overdue', late.overdue === true);
}

console.log('\n7. Rolling cycle-length average learns from her own history, like TDEE does');
{
  const data = cycle.defaultData();
  ok('starts at the textbook default', data.avgCycleLength === 28);

  data.periodStarts = ['2026-04-01', '2026-04-30']; // 29-day gap
  cycle.recomputeCycleLength(data);
  ok('updates from a single real gap', data.avgCycleLength === 29);

  data.periodStarts.push('2026-05-31'); // another 31-day gap
  cycle.recomputeCycleLength(data);
  ok('averages across multiple logged gaps (29, 31 -> 30)', data.avgCycleLength === 30);
}

console.log('\n8. Rolling average ignores an obviously bad gap (e.g. a duplicate or fat-fingered date)');
{
  const data = cycle.defaultData();
  data.periodStarts = ['2026-01-01', '2026-01-01', '2026-01-29']; // a same-day duplicate, then a real 28-day gap
  cycle.recomputeCycleLength(data);
  ok('a zero-length gap from a duplicate entry does not corrupt the average', data.avgCycleLength === 28);
}

console.log('\n9. The receptivity curve: shape sanity on a textbook 28-day cycle');
{
  const v = (day) => cycle.curveValueAt(day, 28, 5, 14);
  ok('day 1 (period) is low', v(1) < 40);
  ok('day 27 (late luteal / PMS window) is the lowest point', v(27) < v(1));
  ok('around ovulation (day 14 in this cycle) is the highest point', v(14) > v(7) && v(14) > v(21));
  ok('every sampled value stays within the 0-100 index', [0, 3, 7, 10, 14, 18, 21, 25, 28].every((d) => v(d) >= 0 && v(d) <= 100));
}

console.log('\n10. The receptivity curve: does not break on unusual settings');
{
  const days = Array.from({ length: 31 }, (_, i) => i);
  const shortCycleVals = days.map((d) => cycle.curveValueAt(d, 21, 7, 14));
  const longLutealVals = days.map((d) => cycle.curveValueAt(d, 30, 3, 19));
  ok('a short cycle with a long period stays finite and in range at every sampled day',
    shortCycleVals.every((v) => Number.isFinite(v) && v >= 0 && v <= 100));
  ok('a long luteal phase relative to cycle length stays finite and in range at every sampled day',
    longLutealVals.every((v) => Number.isFinite(v) && v >= 0 && v <= 100));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
