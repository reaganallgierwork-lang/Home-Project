/* Covers importing a training program from a spreadsheet: reading .xlsx and
   .csv, finding columns by header, skipping pre-program rows, turning rows
   into the right kind of workout block, placing everything from a chosen
   start date, and the store side — overlap detection, replace vs add, and
   clearing a routine. Uses made-up sample files in test/fixtures. */

import { readFile } from 'node:fs/promises';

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

const I = await import('../js/importer.js');
const W = await import('../js/workouts.js');
const store = await import('../js/store.js');

const fileFrom = async (path) => {
  const buf = await readFile(new URL(path, import.meta.url));
  return { name: path.split('/').pop(), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};

console.log('\nReading an .xlsx program');
const sheets = await I.readTable(await fileFrom('./fixtures/sample-program.xlsx'));
ok('every sheet is read, in order', sheets.map((s) => s.name).join() === 'Program,Notes');
const parsed = I.parseRoutine(sheets);
ok('the sheet with an Exercise column is the one used', parsed.sheetName === 'Program');
ok('pre-program / completed rows are skipped', parsed.skipped === 1, `skipped ${parsed.skipped}`);
ok('every planned row is kept', parsed.items.length === 8, `got ${parsed.items.length}`);
ok('Excel dates are read as real dates', parsed.firstDate === '2027-03-08', parsed.firstDate);
ok('day offsets come from the dates', parsed.items.map((x) => x.offset).join() === '0,0,2,5,7,8,12,13');
ok('week count is right', parsed.weeks === 2);

console.log('\nTurning rows into workouts');
const exercises = W.buildDefaultExercises();
const { plan, newExercises } = I.buildPlan(parsed, parsed.firstDate, exercises, 'prog1');
const st = { exercises: [...exercises, ...newExercises] };
const day = (d) => plan[d][0];
ok('one planned workout per date', Object.keys(plan).length === 7);
ok('a day\'s rows become one workout, named by week and exercises',
  day('2027-03-08').name === 'Week 1: Bench press + Strict pull-ups', day('2027-03-08').name);
ok('the block and window become the workout note', day('2027-03-08').note === 'Block A · 15 min');
const bench = day('2027-03-08').blocks[0];
ok('sets x reps @ load becomes straight sets', bench.type === 'straight' && bench.sets.length === 5
  && bench.sets.every((s) => s.reps === 5 && s.weight === 185));
ok('an exercise already in the library is reused, not duplicated', W.exerciseName(st, bench.exerciseId) === 'Bench Press');
ok('prescription and coaching note are kept on the block', bench.note === '1 set every 2:00 — Leave 2 in reserve.');
ok('an exercise not in the library is created once', newExercises.map((e) => e.name).sort().join() === 'Kettlebell circuit,Side plank w/ hip dip,Strict pull-ups'
  || newExercises.map((e) => e.name).sort().join() === 'Side plank w/ hip dip,Strict pull-ups', newExercises.map((e) => e.name).join());
const row = day('2027-03-10').blocks[0];
ok('"4 x 500m" becomes four 500 m distance sets', row.type === 'straight' && row.sets.length === 4 && row.sets.every((s) => s.distance === 500));
ok('...described as distance, not reps', W.describeBlock(st, row) === '4 × 500 m', W.describeBlock(st, row));
const amrap = day('2027-03-13').blocks[0];
ok('an AMRAP row becomes an AMRAP block with its minutes', amrap.type === 'amrap' && amrap.minutes === 14);
ok('...keeping the written movements as its note', /5 pull-ups/.test(amrap.note));
const kb = day('2027-03-16');
ok('a free-form workout keeps its own name and cap', kb.blocks[0].type === 'rft' && kb.blocks[0].name === 'Kettlebell circuit' && kb.blocks[0].capMinutes === 15);
ok('an all-bonus day is marked optional', /Optional/.test(kb.note));
const dt = day('2027-03-20').blocks[0];
ok('"5 rounds for time" becomes a 5-round for-time block', dt.type === 'rft' && dt.rounds === 5);
const plank = day('2027-03-21').blocks[0];
ok('"6/side" reads as 6 reps', plank.sets.length === 2 && plank.sets[0].reps === 6);

console.log('\nEffective start date');
const shifted = I.buildPlan(parsed, '2027-04-07', exercises, 'prog2').plan;
const days = Object.keys(shifted).sort();
ok('the first workout lands on the chosen start date', days[0] === '2027-04-07');
ok('spacing between workouts is preserved', days.join() === ['2027-04-07', '2027-04-09', '2027-04-12', '2027-04-14', '2027-04-15', '2027-04-19', '2027-04-20'].join(), days.join());
ok('a daylight-saving change never shifts a day', I.shiftDay('2027-03-13', 1) === '2027-03-14' && I.shiftDay('2026-11-01', 1) === '2026-11-02');

console.log('\nCSV with Week + Day instead of dates');
const csv = I.parseRoutine(await I.readTable(await fileFrom('./fixtures/sample-program.csv')));
ok('rows are read, quotes and "" escapes included', csv.items.length === 4 && csv.items[0].note === 'Rest 3:00, "easy" first set');
ok('weekday names place workouts within each week', csv.items.map((x) => x.offset).join() === '0,3,7,10');
ok('no dates in the file, so no file start date', csv.firstDate === null);
const csvPlan = I.buildPlan(csv, '2027-05-03', W.buildDefaultExercises(), 'p').plan;
ok('"5km" becomes a 5 km distance set', csvPlan['2027-05-06'][0].blocks[0].sets[0].distance === 5000);
ok('an EMOM row becomes an EMOM block', csvPlan['2027-05-13'][0].blocks[0].type === 'emom' && csvPlan['2027-05-13'][0].blocks[0].minutes === 10);

console.log('\nFiles that can\'t be imported say why');
const fails = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
ok('no Exercise column', /Exercise/.test(fails(() => I.parseRoutine([{ name: 'x', rows: [['a', 'b'], [1, 2]] }]))));
ok('no Date, and no Week + Day', /Date/.test(fails(() => I.parseRoutine([{ name: 'x', rows: [['Exercise', 'Sets'], ['Squat', 3]] }]))));

console.log('\nStore: import, overlap, replace or add, clear');
store.hardReset();
const progA = { id: 'A', name: 'Program A', startDay: '2027-03-08', createdAt: 1 };
const builtA = I.buildPlan(parsed, '2027-03-08', store.get().exercises, 'A');
ok('no overlap on an empty calendar', store.planOverlap(Object.keys(builtA.plan)).length === 0);
store.importProgram({ program: progA, ...builtA }, 'add');
ok('the plan is written to its dates', store.plannedFor('2027-03-08')[0].programId === 'A');
ok('new exercises join the library', store.get().exercises.some((e) => e.name === 'Strict pull-ups'));
ok('programSpan reports the range', JSON.stringify(store.programSpan('A')) === JSON.stringify({ first: '2027-03-08', last: '2027-03-21', workouts: 7 }));

const builtB = I.buildPlan(parsed, '2027-03-15', store.get().exercises, 'B');
const overlap = store.planOverlap(Object.keys(builtB.plan));
ok('overlapping dates are found', overlap.join() === '2027-03-15,2027-03-20', overlap.join());
ok('the second import reuses exercises the first one created', builtB.newExercises.length === 0);

const snapshot = JSON.stringify(store.get().plan);
store.importProgram({ program: { id: 'B', name: 'Program B', startDay: '2027-03-15', createdAt: 2 }, ...builtB }, 'add');
ok('"add": an overlapping day keeps the old workout and gains the new one',
  store.plannedFor('2027-03-15').map((w) => w.programId).join() === 'A,B');

/* Reset to just A, then try replace. */
store.update((s) => { s.plan = JSON.parse(snapshot); s.programs = s.programs.filter((p) => p.id === 'A'); });
store.importProgram({ program: { id: 'B', name: 'Program B', startDay: '2027-03-15', createdAt: 2 }, ...builtB }, 'replace');
ok('"replace": an overlapping day holds only the new workout', store.plannedFor('2027-03-15').map((w) => w.programId).join() === 'B');
ok('"replace": days that didn\'t overlap are untouched', store.plannedFor('2027-03-08')[0].programId === 'A');

store.saveSession({ id: 'S1', day: '2027-03-08', name: 'Done one', planId: store.plannedFor('2027-03-08')[0].id, blocks: [], finishedAt: 1 });
store.clearProgram('A');
ok('clear removes every workout that routine planned', !Object.values(store.get().plan).flat().some((w) => w.programId === 'A'));
ok('...and the routine itself', !store.get().programs.some((p) => p.id === 'A'));
ok('...but other routines stay', store.plannedFor('2027-03-15').length === 1);
ok('...and workouts already logged from it are kept', store.get().sessions.some((x) => x.id === 'S1'));

const fullyReplaced = I.buildPlan(parsed, '2027-03-08', store.get().exercises, 'C');
store.update((s) => { s.plan = {}; s.programs = []; });
store.importProgram({ program: { id: 'D', name: 'D', startDay: '2027-03-08', createdAt: 1 }, ...I.buildPlan(parsed, '2027-03-08', store.get().exercises, 'D') }, 'add');
store.importProgram({ program: { id: 'C', name: 'C', startDay: '2027-03-08', createdAt: 2 }, ...fullyReplaced }, 'replace');
ok('a routine fully replaced by another is dropped from the list', store.get().programs.map((p) => p.id).join() === 'C');

console.log('\nEditing a routine day by day');
store.update((s) => { s.plan = {}; s.programs = []; });
store.importProgram({ program: { id: 'E', name: 'E', startDay: '2027-03-08', createdAt: 1 }, ...I.buildPlan(parsed, '2027-03-08', store.get().exercises, 'E') }, 'add');
const mon = JSON.parse(JSON.stringify(store.plannedFor('2027-03-08')[0]));
mon.name = 'Heavy bench';
mon.blocks[0].sets.forEach((x) => { x.weight = 195; });
mon.blocks.pop();
store.savePlannedEntry(mon, '2027-03-08', '2027-03-08');
const monNow = store.plannedFor('2027-03-08');
ok('an edit in place keeps it on its date, once', monNow.length === 1 && monNow[0].id === mon.id);
ok('...with the new name, weights and blocks', monNow[0].name === 'Heavy bench' && monNow[0].blocks.length === 1 && monNow[0].blocks[0].sets[0].weight === 195);
ok('...and still belongs to its routine', monNow[0].programId === 'E');
ok('the saved copy is not shared with the editor', (mon.blocks[0].sets[0].weight = 1, store.plannedFor('2027-03-08')[0].blocks[0].sets[0].weight === 195));

const wed = store.plannedFor('2027-03-10')[0];
store.savePlannedEntry(wed, '2027-03-10', '2027-03-11');
ok('moving to a free date takes it off the old one', !store.plannedFor('2027-03-10').length && store.plannedFor('2027-03-11')[0].id === wed.id);

const sat = store.plannedFor('2027-03-13')[0];
const monId = store.plannedFor('2027-03-08')[0].id;
store.savePlannedEntry(sat, '2027-03-13', '2027-03-08', 'swap');
ok('"swap": it lands on the new date alone', store.plannedFor('2027-03-08').map((w) => w.id).join() === sat.id);
ok('"swap": what was there moves to the old date', store.plannedFor('2027-03-13').map((w) => w.id).join() === monId);

const tue = store.plannedFor('2027-03-16')[0];
store.savePlannedEntry(tue, '2027-03-16', '2027-03-15', 'add');
ok('"keep both": the date holds both workouts', store.plannedFor('2027-03-15').length === 2 && !store.plannedFor('2027-03-16').length);

store.savePlannedEntry({ id: 'new1', programId: 'E', name: '', note: 'Easy 30 min run', blocks: [] }, null, '2027-03-09');
ok('a new day is added to the routine', store.plannedFor('2027-03-09')[0].programId === 'E' && store.plannedFor('2027-03-09')[0].note === 'Easy 30 min run');
ok('programDays lists them in date order', store.programDays('E').map((x) => x.day).slice(0, 3).join() === '2027-03-08,2027-03-09,2027-03-11');

store.deletePlannedEntry('2027-03-09', 'new1');
ok('removing a day takes it off the calendar', !('2027-03-09' in store.get().plan));
store.renameProgram('E', '  Spring block  ');
ok('a routine can be renamed', store.get().programs.find((p) => p.id === 'E').name === 'Spring block');
store.renameProgram('E', '   ');
ok('...but not to a blank name', store.get().programs.find((p) => p.id === 'E').name === 'Spring block');
store.programDays('E').forEach(({ day, entry }) => store.deletePlannedEntry(day, entry.id));
ok('removing every day drops the routine', !store.get().programs.length);

const saved = JSON.parse(mem['habitforge.v1'] || '{}');
ok('edits are saved to the phone, not just memory', saved.plan && typeof saved.plan === 'object');

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
