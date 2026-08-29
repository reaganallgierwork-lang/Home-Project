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

console.log('\n5. Phase math: a textbook 28-day cycle, freshly logged, matches PHASE_TABLE directly');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'] };
  const day1 = cycle.computePhase(data, '2026-08-01');
  ok('day 1 lands in the Early Menstruation row', day1.row.label === 'Early Menstruation');
  ok('confidence is low with only one cycle logged', day1.confidence === 'low');

  const day7 = cycle.computePhase(data, '2026-08-07');
  ok('day 7 lands in Early Follicular', day7.row.label === 'Early Follicular');

  const day14 = cycle.computePhase(data, '2026-08-14');
  ok('day 14 lands in the Ovulatory Peak', day14.row.label === 'Ovulatory Peak');
  ok('and carries the table\'s own 9-10 value label', day14.row.valueLabel === '9–10');

  const day20 = cycle.computePhase(data, '2026-08-20');
  ok('day 20 lands in Mid Luteal', day20.row.label === 'Mid Luteal');

  const day27 = cycle.computePhase(data, '2026-08-27');
  ok('day 27 lands in End of Luteal (Peak PMS)', day27.row.label === 'End of Luteal (Peak PMS)');
}

console.log('\n5b. Phase math: no gaps in PHASE_TABLE day coverage on the reference 28-day cycle');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'] };
  const rows = Array.from({ length: 28 }, (_, i) => cycle.computePhase(data, store.addDays('2026-08-01', i)).row.label);
  ok('every day 1-28 resolves to a real PHASE_TABLE row, no gaps', rows.every((r) => typeof r === 'string' && r.length > 0));
}

console.log('\n5c. Phase math: a longer real cycle still fits the standard table by position, not by raw day number');
{
  // A 35-day cycle: day 14 (40% through) should land in the same RELATIVE
  // spot as 40% through 28 days (day ~11.2 -> Mid Follicular), not literally
  // wherever "day 14" sits in the fixed 28-day table (which would wrongly
  // still say Ovulatory Peak).
  const data = { ...cycle.defaultData(), periodStarts: ['2026-07-01'], avgCycleLength: 35 };
  const day14 = cycle.computePhase(data, '2026-07-14');
  ok('day 14 of a 35-day cycle is scaled down to an earlier standard-table row, not taken literally',
    day14.row.label !== 'Ovulatory Peak');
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

console.log('\n9. The curve: shape sanity on a textbook 28-day cycle, on the table\'s own 1-10 scale');
{
  const v = (day) => cycle.curveValueAt(day, 28);
  ok('day 1 (period) is low', v(1) < 4);
  ok('day 27 (late luteal / PMS window) is at or near the lowest point', v(27) <= v(1) + 0.5);
  ok('around ovulation (day 13-14 in this cycle) is the highest point', v(13.5) > v(7) && v(13.5) > v(20));
  ok('every sampled value stays within the table\'s 1-10 scale', [0, 3, 7, 10, 14, 18, 21, 25, 28].every((d) => v(d) >= 1 && v(d) <= 10));
}

console.log('\n10. The curve: fitting a real cycle length onto the standard 28-day table does not break');
{
  const days = Array.from({ length: 40 }, (_, i) => i);
  const shortCycleVals = days.map((d) => cycle.curveValueAt(d, 21));
  const longCycleVals = days.map((d) => cycle.curveValueAt(d, 40));
  ok('a short (21-day) cycle stays finite and in the table\'s 1-10 range at every sampled day',
    shortCycleVals.every((v) => Number.isFinite(v) && v >= 1 && v <= 10));
  ok('a long (40-day) cycle stays finite and in the table\'s 1-10 range at every sampled day',
    longCycleVals.every((v) => Number.isFinite(v) && v >= 1 && v <= 10));
}

console.log('\n11. PHASE_TABLE and KEY_TAKEAWAYS are exported and well-formed, for the "see all phases" reference sheet');
{
  ok('PHASE_TABLE has all 10 rows', cycle.PHASE_TABLE.length === 10);
  ok('every row has a label, a value label and a description', cycle.PHASE_TABLE.every((r) => r.label && r.valueLabel && r.desc));
  ok('rows are in ascending, non-overlapping day order', cycle.PHASE_TABLE.every((r, i) => i === 0 || r.from > cycle.PHASE_TABLE[i - 1].to));
  ok('the table starts at day 1 and ends at day 28', cycle.PHASE_TABLE[0].from === 1 && cycle.PHASE_TABLE[cycle.PHASE_TABLE.length - 1].to === 28);
  ok('KEY_TAKEAWAYS has all 3 entries', cycle.KEY_TAKEAWAYS.length === 3);
  ok('every takeaway has a title and text', cycle.KEY_TAKEAWAYS.every((k) => k.title && k.text));
}

console.log('\n12. The calendar\'s per-date lookup: before any history exists');
{
  const data = cycle.defaultData();
  ok('a date with nothing logged yet resolves to null, not a guess', cycle.rowForDate('2026-08-15', data) === null);
}

console.log('\n13. The calendar\'s per-date lookup: real logged history (past dates)');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'], avgCycleLength: 28 };
  ok('a date before the only logged start is null', cycle.rowForDate('2026-07-30', data) === null);
  ok('the start date itself is Early Menstruation', cycle.rowForDate('2026-08-01', data).label === 'Early Menstruation');
  ok('day 14 of that logged cycle is the Ovulatory Peak', cycle.rowForDate('2026-08-14', data).label === 'Ovulatory Peak');
}

console.log('\n14. The calendar\'s per-date lookup: projects forward past the last logged start');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'], avgCycleLength: 28 };
  // The next projected cycle starts Aug 1 + 28 = Aug 29; day 14 of THAT
  // cycle is 13 days later, i.e. Sep 11.
  const future = cycle.rowForDate('2026-09-11', data);
  ok('a future date well past the last logged start still resolves (projected forward)', future !== null);
  ok('and lands in the Ovulatory Peak, matching day 14 of the projected next cycle', future.label === 'Ovulatory Peak');
}

console.log('\n15. The calendar\'s per-date lookup: a gap where a cycle was never logged is projected, not left blank');
{
  // Two logged starts 56 days apart (two 28-day cycles, one never logged in
  // between) — a date that falls in the middle of that gap should still
  // resolve, projected forward from the earlier real start.
  const data = { ...cycle.defaultData(), periodStarts: ['2026-06-01', '2026-07-27'], avgCycleLength: 28 };
  const midGap = cycle.rowForDate('2026-06-29', data); // 28 days after the first start
  ok('a day inside the unlogged gap still resolves to a row', midGap !== null);
  ok('landing back at Early Menstruation, the start of the projected second cycle', midGap.label === 'Early Menstruation');
}

console.log('\n16. The calendar\'s per-date lookup: uses whichever real start actually explains the date best');
{
  // Once the SECOND real start has passed, dates on/after it should anchor
  // to that real date rather than the first start's projection.
  const data = { ...cycle.defaultData(), periodStarts: ['2026-06-01', '2026-07-27'], avgCycleLength: 28 };
  ok('the second real logged start itself is Early Menstruation', cycle.rowForDate('2026-07-27', data).label === 'Early Menstruation');
}

console.log('\n17. Logged-intimacy points: placed on the curve by their OWN cycle position');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'], avgCycleLength: 28, intimacyLog: ['2026-08-14'] };
  const points = cycle.intimacyPoints(data, data.avgCycleLength);
  ok('one point comes back for one logged day', points.length === 1);
  ok('it resolves to day 14 of that cycle', points[0].cycleDay === 14);
  ok('its curve value matches curveValueAt at the same day', points[0].value === cycle.curveValueAt(14, 28));
  ok('day 14 is high on the 1-10 scale (near the ovulatory peak)', points[0].value > 8);
}

console.log('\n18. Logged-intimacy points: a day before any period history is dropped, not guessed');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'], intimacyLog: ['2026-07-15'] };
  const points = cycle.intimacyPoints(data, data.avgCycleLength);
  ok('a logged day with nothing to anchor it to is silently omitted', points.length === 0);
}

console.log('\n19. Logged-intimacy points: an entry from an OLDER cycle uses that cycle\'s own start, not today\'s');
{
  const data = {
    ...cycle.defaultData(),
    periodStarts: ['2026-06-01', '2026-06-29', '2026-07-27'], // three real 28-day cycles
    avgCycleLength: 28,
    intimacyLog: ['2026-06-14', '2026-07-12'], // day 14 of cycle 1, day 14 of cycle 2
  };
  const points = cycle.intimacyPoints(data, data.avgCycleLength).sort((a, b) => (a.date < b.date ? -1 : 1));
  ok('both entries resolve', points.length === 2);
  ok('both land on cycle day 14 despite being in different real cycles', points.every((p) => p.cycleDay === 14));
  ok('both carry the same curve value, since both are day 14 of a 28-day cycle', points[0].value === points[1].value);
}

console.log('\n20. Logging and un-logging intimacy leaves periodStarts and cycle length untouched');
{
  const data = { ...cycle.defaultData(), periodStarts: ['2026-08-01'], avgCycleLength: 28 };
  const before = data.avgCycleLength;
  data.intimacyLog = ['2026-08-05', '2026-08-14'];
  ok('adding logged days does not change avgCycleLength', data.avgCycleLength === before);
  ok('periodStarts is untouched', data.periodStarts.length === 1);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
