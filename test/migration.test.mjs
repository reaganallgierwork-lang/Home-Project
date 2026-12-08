/* Proves the Hydration migration (binary -> counted cups) preserves history
   for anyone who already had the app running before this change, and that it
   only ever runs once per device. Polyfills localStorage since store.js
   expects a browser. */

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

console.log('\nHydration migration');
{
  /* Simulate a real pre-migration save: Hydration is still a plain binary
     habit, logged as a normal 0/1, mixed with other habits. */
  const OLD = {
    version: 1,
    settings: { dailyTotal: 100, escalationStep: 0.34, maxBoost: 1, recoveryDays: 3, redemptionShare: 0.5, tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92], metaQualifyTierIndex: 3, comebackGoalShare: 0.7, streakMilestones: [3, 7] },
    habits: [
      { id: 'hydro1', name: 'Hydration', emoji: '💧', type: 'binary', weight: 10, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' },
      { id: 'other1', name: 'Training', emoji: '🏋️', type: 'binary', weight: 20, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' },
    ],
    log: {
      '2026-06-01': { hydro1: 1, other1: 1 },
      '2026-06-02': { hydro1: 0, other1: 1 },
      '2026-06-03': { other1: 1 },          // hydration simply unlogged
      '2026-06-04': { hydro1: 1, other1: 0 },
    },
    seen: ['x'],
  };
  mem['habitforge.v1'] = JSON.stringify(OLD);

  const s1 = store.load();
  const hab = s1.habits.find((h) => h.id === 'hydro1');

  ok('habit converts to a counter', hab.type === 'scale' && hab.inputStyle === 'counter');
  ok('goal is 150oz in 8oz cups', hab.max === 150 && hab.step === 8 && hab.unit === 'oz');
  ok('full goal is required to keep the streak, matching the old "yes"', hab.threshold === 150);

  ok('a past "yes" day is carried over as maxed (same score as before)', s1.log['2026-06-01'].hydro1 === 150);
  ok('a past "no" day stays at 0/false, not maxed', s1.log['2026-06-02'].hydro1 === 0);
  ok('a past unlogged day is still unlogged', !('hydro1' in s1.log['2026-06-03']));
  ok('every occurrence is converted, not just the first', s1.log['2026-06-04'].hydro1 === 150);
  ok('other habits and settings are untouched', s1.habits.find((h) => h.id === 'other1').type === 'binary');
  ok('other data (seen list) survives the migration', s1.seen.includes('x'));

  /* Confirm the score math actually works out the same as it did before —
     the whole point of carrying old "yes" days over as 150, not just a
     type change that happens to look right. */
  const { compute } = await import('../js/engine.js');
  const r = compute(s1, '2026-06-04');
  ok('a maxed pre-migration day still earns full points for that habit',
    Math.abs(r.byDay['2026-06-01'].byHabit.hydro1.fraction - 1) < 1e-9);

  /* Re-save (as the app naturally does after any log change) and reload —
     the migration flag must stick, so a later manual switch back to binary
     is never silently reverted. */
  store.save();
  store.update((s) => {
    const h2 = s.habits.find((x) => x.id === 'hydro1');
    h2.type = 'binary'; // pretend the user manually reverted it in Settings
  });
  const raw2 = JSON.parse(mem['habitforge.v1']);
  ok('migration flag persisted so it will not re-run on next load', raw2.migratedHydrationV1 === true);
}

console.log('\nCalorie budget migration');
{
  /* A save from just before the calorie-budget goal type shipped: no such
     habit exists yet, and the flag is absent (same as any real device). */
  const OLD = {
    version: 1,
    settings: { dailyTotal: 100, escalationStep: 0.34, maxBoost: 1, recoveryDays: 3, redemptionShare: 0.5, tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92], metaQualifyTierIndex: 3, comebackGoalShare: 0.7, streakMilestones: [3, 7], tdee: 2400 },
    habits: [
      { id: 'other1', name: 'Training', emoji: '🏋️', type: 'binary', weight: 20, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' },
    ],
    log: {},
    seen: [],
  };
  mem['habitforge.v1'] = JSON.stringify(OLD);

  // store.load() only re-parses localStorage the first time it's ever
  // called (it caches after that) — the Hydration test above already
  // called it once this process, so importBackup() is used here instead:
  // it always re-normalises whatever is handed to it, same code path.
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const s1 = await store.importBackup(blob);
  const added = s1.habits.find((h) => h.goalSource === 'tdee');

  ok('a Calorie budget habit is added automatically', !!added);
  ok('weighted at 10, as requested', added?.weight === 10);
  ok('linked to calories', added?.nutritionLink === 'calories');
  ok('its cached goal reflects whatever TDEE was already set (2400 - 500)', added?.max === 1900);
  ok('the pre-existing habit is untouched', s1.habits.find((h) => h.id === 'other1').type === 'binary');

  store.save();
  const raw2 = JSON.parse(mem['habitforge.v1']);
  ok('migration flag persisted', raw2.migratedCalorieBudgetV1 === true);
  ok('exactly one calorie-budget habit was added, not duplicated in the saved file',
    raw2.habits.filter((h) => h.goalSource === 'tdee').length === 1);
}

console.log('\nCalorie budget migration: picks up food already logged the same day it runs');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92], tdee: 2600 },
    habits: [
      { id: 'other2', name: 'Training', type: 'binary', weight: 20, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' },
    ],
    log: {},
    nutritionLog: {
      '2026-08-18': [{ id: 'f3', name: 'Lunch', calories: 900 }],
    },
    meals: [],
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  const added = restored.habits.find((h) => h.goalSource === 'tdee');
  ok('the new habit immediately reflects food logged that same day, not "—"', restored.log['2026-08-18']?.[added.id] === 900);
}

console.log('\nProtein-link migration');
{
  // A save with the exact starter habit shape: a counter someone has
  // already customised into a protein goal (the real-world scenario this
  // fixes), but never manually linked to the food log.
  const OLD = {
    version: 1,
    settings: { dailyTotal: 100, escalationStep: 0.34, maxBoost: 1, recoveryDays: 3, redemptionShare: 0.5, tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92], metaQualifyTierIndex: 3, comebackGoalShare: 0.7, streakMilestones: [3, 7], tdee: 2600 },
    habits: [
      { id: 'p1', name: 'Protein target', emoji: '', type: 'scale', inputStyle: 'counter', weight: 10, max: 145, threshold: 145, step: 5, unit: 'g', stepLabel: 'scoop', nutritionLink: null, archived: false, createdAt: '2026-06-01' },
      { id: 'other1', name: 'Training', emoji: '🏋️', type: 'binary', weight: 20, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' },
    ],
    log: { '2026-06-01': { p1: 90, other1: 1 } },
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const s1 = await store.importBackup(blob);
  const p1 = s1.habits.find((h) => h.id === 'p1');

  ok('a counter habit named like a protein goal gets linked automatically', p1.nutritionLink === 'protein');
  ok('its past manually-logged values are untouched (still 90 for that day)', s1.log['2026-06-01'].p1 === 90);
  ok('other habits are untouched', s1.habits.find((h) => h.id === 'other1').type === 'binary');

  const raw2 = JSON.parse(mem['habitforge.v1']);
  ok('migration flag persisted', raw2.migratedProteinLinkV1 === true);
}

console.log('\nProtein-link migration: a stale hand-tapped value is corrected immediately');
{
  // The actual reported bug: someone was hand-tapping a protein counter
  // AND separately logging real food, so the two numbers disagree — the
  // habit must show the true food total the instant it links, not keep
  // showing the leftover hand-tapped number until the next food edit.
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      { id: 'p3', name: 'Protein target', type: 'scale', inputStyle: 'counter', weight: 10, max: 145, threshold: 145, nutritionLink: null, archived: false, createdAt: '2026-06-01' },
    ],
    log: { '2026-08-18': { p3: 90 } }, // stale hand-tapped value
    nutritionLog: {
      '2026-08-18': [
        { id: 'f1', name: 'Chicken', calories: 300, protein: 120 },
        { id: 'f2', name: 'Shake', calories: 200, protein: 89 },
      ], // real food total: 209g, not 90
    },
    meals: [],
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  ok('the habit is linked', restored.habits.find((h) => h.id === 'p3').nutritionLink === 'protein');
  ok('its value is corrected to the real food total (209), not left at the stale 90',
    restored.log['2026-08-18'].p3 === 209);
}

console.log('\nProtein-link migration: things it correctly leaves alone');
{
  const cases = [
    {
      label: 'a binary "Protein target" (never customised into a counter) is left unlinked — nutritionLink only applies to counters',
      habit: { id: 'b1', name: 'Protein target', type: 'binary', weight: 10, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' },
      expectLinked: false,
    },
    {
      label: 'a counter already linked to a DIFFERENT nutrient is not overwritten',
      habit: {
        id: 'c1', name: 'Protein target', type: 'scale', inputStyle: 'counter', weight: 10, max: 145, threshold: 145, nutritionLink: 'carbs', archived: false, createdAt: '2026-06-01',
      },
      expectLinked: 'carbs',
    },
    {
      label: 'a counter with no mention of "protein" in its name is left alone',
      habit: {
        id: 'd1', name: 'Water', type: 'scale', inputStyle: 'counter', weight: 10, max: 150, threshold: 150, nutritionLink: null, archived: false, createdAt: '2026-06-01',
      },
      expectLinked: null,
    },
  ];
  for (const { label, habit, expectLinked } of cases) {
    const raw = {
      version: 1,
      settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
      habits: [habit],
      log: {},
      seen: [],
    };
    const blob = new Blob([JSON.stringify(raw)]);
    blob.text = async () => JSON.stringify(raw);
    const restored = await store.importBackup(blob);
    ok(label, restored.habits[0].nutritionLink === (expectLinked === false ? null : expectLinked));
  }
}

console.log('\nProtein-link migration: case-insensitive and runs only once');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [{
      id: 'p2', name: 'PROTEIN GOAL', type: 'scale', inputStyle: 'counter', weight: 10, max: 150, threshold: 150, nutritionLink: null, archived: false, createdAt: '2026-06-01',
    }],
    log: {},
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  ok('matches regardless of case or exact wording ("PROTEIN GOAL")', restored.habits[0].nutritionLink === 'protein');

  // Simulate the user deliberately unlinking it afterward, then reloading —
  // the migration must never relink something you turned back off.
  store.update((s) => { s.habits[0].nutritionLink = null; });
  const raw2 = JSON.parse(mem['habitforge.v1']);
  const blob2 = new Blob([JSON.stringify(raw2)]);
  blob2.text = async () => JSON.stringify(raw2);
  const restored2 = await store.importBackup(blob2);
  ok('unlinking it and reloading does not bring the link back — the migration only ever runs once',
    restored2.habits[0].nutritionLink === null);
}

console.log('\nNutrition resync migration: fixes a device that already linked under the old bug');
{
  // This is the actual reported scenario: the habit is ALREADY linked
  // (migratedProteinLinkV1 already true, so that migration is a no-op
  // here) but its log value is stale from before the resync fix existed.
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      { id: 'p4', name: 'Protein target', type: 'scale', inputStyle: 'counter', weight: 10, max: 145, threshold: 145, nutritionLink: 'protein', archived: false, createdAt: '2026-06-01' },
    ],
    log: { '2026-08-18': { p4: 90 } },
    nutritionLog: {
      '2026-08-18': [
        { id: 'f4', name: 'Chicken', calories: 300, protein: 120 },
        { id: 'f5', name: 'Shake', calories: 200, protein: 89 },
      ],
    },
    meals: [],
    seen: [],
    migratedProteinLinkV1: true, // already migrated, under the old bug
    // migratedNutritionResyncV1 intentionally absent
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  ok('the already-linked habit is corrected to the real total (209), not stuck at 90',
    restored.log['2026-08-18'].p4 === 209);
  ok('resync flag persisted so it will not re-run', restored.migratedNutritionResyncV1 === true);
}

console.log('\nNutrition resync migration: does nothing when data is already correct');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      { id: 'p5', name: 'Protein target', type: 'scale', inputStyle: 'counter', weight: 10, max: 145, threshold: 145, nutritionLink: 'protein', archived: false, createdAt: '2026-06-01' },
    ],
    log: { '2026-08-18': { p5: 120 } }, // already correct
    nutritionLog: {
      '2026-08-18': [{ id: 'f6', name: 'Chicken', calories: 300, protein: 120 }],
    },
    meals: [],
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  ok('an already-correct value is left exactly as it was', restored.log['2026-08-18'].p5 === 120);
}

console.log('\nSleep scale migration: existing 1-5 Sleep quality habit moves to 1-10');
{
  // The exact starter habit shape (config.js DEFAULT_HABITS), with real
  // rated history at the old 1-5 scale.
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      { id: 's1', name: 'Sleep quality', icon: 'moon', type: 'scale', inputStyle: 'rating', weight: 12, max: 5, threshold: 3, archived: false, createdAt: '2026-06-01' },
      { id: 'other1', name: 'Training', type: 'binary', weight: 20, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' },
    ],
    log: {
      '2026-06-01': { s1: 4, other1: 1 },
      '2026-06-02': { s1: 2, other1: 1 },
      '2026-06-03': { other1: 1 }, // sleep simply unrated that day
    },
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  const s1 = restored.habits.find((h) => h.id === 's1');

  ok('the scale moves from 5 to 10', s1.max === 10);
  ok('the "good day" bar scales proportionally (3/5 -> 6/10)', s1.threshold === 6);
  ok('a past 4/5 rating becomes 8/10, not left at 4', restored.log['2026-06-01'].s1 === 8);
  ok('a past 2/5 rating becomes 4/10', restored.log['2026-06-02'].s1 === 4);
  ok('an unrated day is still unrated', !('s1' in restored.log['2026-06-03']));
  ok('other habits are untouched', restored.habits.find((h) => h.id === 'other1').type === 'binary');

  store.save();
  const raw2 = JSON.parse(mem['habitforge.v1']);
  ok('migration flag persisted so it will not re-run', raw2.migratedSleepScaleV1 === true);
}

console.log('\nSleep scale migration: leaves an already-customised scale alone');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      // Already moved to a 1-10 scale some other way (e.g. a restored
      // backup from a device that already ran this migration) — must not
      // be doubled again.
      { id: 's2', name: 'Sleep quality', type: 'scale', inputStyle: 'rating', weight: 12, max: 10, threshold: 6, archived: false, createdAt: '2026-06-01' },
    ],
    log: { '2026-06-01': { s2: 8 } },
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  const s2 = restored.habits.find((h) => h.id === 's2');
  ok('an already 1-10 habit is left exactly as it was', s2.max === 10 && s2.threshold === 6);
  ok('its logged value is not re-doubled', restored.log['2026-06-01'].s2 === 8);
}

console.log('\nSleep scale migration: leaves other rating habits alone');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      { id: 'm1', name: 'Mood', type: 'scale', inputStyle: 'rating', weight: 8, max: 5, threshold: 3, archived: false, createdAt: '2026-06-01' },
    ],
    log: { '2026-06-01': { m1: 4 } },
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  const m1 = restored.habits.find((h) => h.id === 'm1');
  ok('a rating habit that is not named "sleep" keeps its 1-5 scale', m1.max === 5);
  ok('its logged value is untouched', restored.log['2026-06-01'].m1 === 4);
}

console.log('\nConfigurable rating scale: addHabit and normalise honour an arbitrary max');
{
  const added = store.addHabit({
    name: 'Energy', type: 'scale', inputStyle: 'rating', weight: 8, max: 10, threshold: 7,
  });
  ok('a new rating habit keeps a custom scale (1-10)', added.max === 10);
  ok('and its own threshold on that scale', added.threshold === 7);

  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      // Corrupt data: threshold left over from a larger scale than the
      // habit now has — normalise() must clamp it, not let it float above.
      { id: 'e1', name: 'Energy', type: 'scale', inputStyle: 'rating', weight: 8, max: 4, threshold: 9, archived: false, createdAt: '2026-06-01' },
    ],
    log: {},
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const restored = await store.importBackup(blob);
  const e1 = restored.habits.find((h) => h.id === 'e1');
  ok('threshold is clamped down to the habit\'s own max, never above it', e1.threshold === 4);
}

console.log('\nWorkout names: generic "Workout" entries cleaned up');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [{ id: 'other1', name: 'Training', type: 'binary', weight: 20, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' }],
    log: {},
    seen: [],
    exercises: [{ id: 'bp', name: 'Bench Press', category: 'Chest', track: 'weight_reps' }],
    templates: [
      { id: 't1', name: 'Workout', blocks: [] },
      { id: 't2', name: 'workout', blocks: [] },
      { id: 't3', name: 'Push Day A', blocks: [] },
    ],
    sessions: [
      { id: 's1', day: '2026-12-04', name: 'Workout', finishedAt: 1, blocks: [{ id: 'b', type: 'straight', exerciseId: 'bp', sets: [] }] },
      { id: 's2', day: '2026-12-03', name: 'Legs', finishedAt: 1, blocks: [] },
      { id: 's3', day: '2026-12-05', name: 'Workout', finishedAt: null, blocks: [] },
    ],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const r = await store.importBackup(blob);
  ok('saved workouts named "Workout" are deleted', r.templates.map((t) => t.id).join() === 't3');
  ok('no logged session is deleted', r.sessions.length === 3);
  ok('a finished "Workout" session is renamed by date and first exercise',
    r.sessions.find((x) => x.id === 's1').name === '12.04.26 - Bench Press Day');
  ok('a session you named is untouched', r.sessions.find((x) => x.id === 's2').name === 'Legs');
  ok('a workout still in progress is left for the finish step to name', r.sessions.find((x) => x.id === 's3').name === 'Workout');

  store.save();
  ok('migration flag persisted so it will not re-run', JSON.parse(mem['habitforge.v1']).migratedWorkoutNamesV1 === true);
}

console.log('\nTraining plan: stored, cleaned on restore, looked up by date');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [{ id: 'other1', name: 'Training', type: 'binary', weight: 20, threshold: 3, max: 5, archived: false, createdAt: '2026-06-01' }],
    log: {}, seen: [],
    programs: [{ id: 'p1', name: '12-Week Strength', startDay: '2026-12-07' }, 'junk', null],
    plan: {
      '2026-12-07': [{ id: 'w1', programId: 'p1', name: 'Upper A', blocks: [{ id: 'b', type: 'straight', exerciseId: 'x', sets: [] }] }, 7, null],
      '2026-12-09': [{ id: 'w2', programId: 'p1', name: 'Lower A' }],
      'not-a-date': [{ id: 'bad', name: 'Nope', blocks: [] }],
      '2026-12-10': 'nonsense',
      '2026-12-11': [],
    },
    sessions: [{ id: 's1', day: '2026-12-07', name: 'Upper A', planId: 'w1', finishedAt: 1, blocks: [] }],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const r = await store.importBackup(blob);
  ok('valid programs survive, junk dropped', r.programs.length === 1 && r.programs[0].name === '12-Week Strength');
  ok('only real date keys with workouts are kept', Object.keys(r.plan).sort().join() === '2026-12-07,2026-12-09');
  ok('non-object entries inside a day are dropped', r.plan['2026-12-07'].length === 1);
  ok('a planned workout with no blocks gets an empty list, not a crash', Array.isArray(r.plan['2026-12-09'][0].blocks));
  ok('plannedFor() finds a day\'s workout', store.plannedFor('2026-12-07')[0].name === 'Upper A');
  ok('plannedFor() on an empty day is an empty list', store.plannedFor('2026-12-08').length === 0);
  ok('nextPlannedDay() skips to the next scheduled date', store.nextPlannedDay('2026-12-07') === '2026-12-09');
  ok('nextPlannedDay() is null past the end of the plan', store.nextPlannedDay('2026-12-09') === null);
  ok('a session keeps its link to the planned workout', r.sessions[0].planId === 'w1');
}

console.log('\nTheme rename migration: old starter names take their themed names, once');
{
  const OLD = {
    version: 1,
    settings: { tierPercents: [0.25, 0.45, 0.65, 0.8, 0.92] },
    habits: [
      { id: 'a', name: 'Bible reading', type: 'binary', weight: 10, archived: false, createdAt: '2026-06-01' },
      { id: 'b', name: '  cold PLUNGE ', type: 'binary', weight: 10, archived: false, createdAt: '2026-06-01' },
      { id: 'c', name: 'My own thing', type: 'binary', weight: 10, archived: false, createdAt: '2026-06-01' },
      { id: 'd', name: 'Hydration', type: 'binary', weight: 10, threshold: 3, max: 5, archived: true, createdAt: '2026-06-01' },
    ],
    log: { '2026-06-01': { a: 1, b: 1, c: 0 } },
    seen: [],
  };
  const blob = new Blob([JSON.stringify(OLD)]);
  blob.text = async () => JSON.stringify(OLD);
  const r = await store.importBackup(blob);
  const by = (id) => r.habits.find((h) => h.id === id);
  ok('Bible reading becomes Holy Writ', by('a').name === 'Holy Writ');
  ok('the match ignores case and stray spaces (Cold plunge -> Frozen Hell)', by('b').name === 'Frozen Hell');
  ok('a name that is not on the list is left exactly as typed', by('c').name === 'My own thing');
  ok('an archived habit is renamed too', by('d').name === 'Quench the Fire');
  ok('the Hydration migration still found its habit before the rename', by('d').inputStyle === 'counter');
  ok('ids and history are untouched', r.log['2026-06-01'].a === 1 && r.log['2026-06-01'].b === 1);
  store.save();
  ok('the flag is persisted so a later rename back is never undone', JSON.parse(mem['habitforge.v1']).migratedThemeNamesV1 === true);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
