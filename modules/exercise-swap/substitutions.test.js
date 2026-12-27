// Run: node --test modules/exercise-swap/substitutions.test.js
// Coverage + ranking checks for the "Suggested by Mizan" replacement table.
const test = require('node:test');
const assert = require('assert');
const S = require('./substitutions.js');
const X = require('./exercise-swap.js');
require('../workout-logger/workout-logger.js');
const LIB = Object.values(globalThis.WorkoutLogger.library);

// The coverage gaps Mizan admits to. Adding an exercise without a real match must show up here.
const GAPS = ['Power Clean (Barbell)', 'Turkish Get-Up (Kettlebell)', 'Turkish Get-Up (Dumbbell)', 'Windmill (Dumbbell)', 'Windmill (Kettlebell)',
  'Hang Power Clean (Barbell)', 'Hang Clean (Barbell)', 'Clean and Press (Barbell)', 'Clean and Jerk (Barbell)', 'Clean and Press (Single Arm, Dumbbell)', 'Double Clean and Press (Kettlebell)',
  'Snatch (Barbell)', 'Power Snatch (Barbell)', 'Hang Snatch (Barbell)', 'Muscle Snatch (Barbell)', 'Snatch Pull (Barbell)', 'Snatch-Grip High Pull (Barbell)', 'Snatch (Single Arm, Dumbbell)'];

test('every logger library exercise is curated, with the same equipment', () => {
  assert.strictEqual(S.list.length, LIB.length);
  LIB.forEach(e => { const p = S.profile(e.name); assert(p, 'not curated: ' + e.name); assert.strictEqual(p.eq, e.cat, e.name); assert(S.patterns[p.pattern], 'unknown pattern ' + p.pattern); });
});

test('every exercise gets suggestions, except the listed gaps, and gaps say so', () => {
  const cov = S.coverage(LIB.map(e => e.name));
  assert.deepStrictEqual(cov.filter(c => !c.count).map(c => c.name).sort(), GAPS.slice().sort());
  cov.filter(c => !c.count).forEach(c => assert(/not guessing/.test(c.gap), c.name));
  const full = cov.filter(c => c.count === 3).length;
  assert(full >= 290, 'only ' + full + ' exercises have 3 picks');
});

test('suggestions are never the lift itself, a hinge, an avoided lift or a skill lift', () => {
  LIB.forEach(e => S.suggest(e.name).items.forEach(x => {
    assert.notStrictEqual(x.name, e.name);
    assert(!X.isAvoided(x.name), e.name + ' -> ' + x.name);
    const p = S.profile(x.name); assert(!p.hinge && !p.noSuggest, e.name + ' -> ' + x.name);
    assert(x.score >= S.MIN_SCORE);
  }));
});

test('suggestions share the movement pattern or a hand-listed related one', () => {
  LIB.forEach(e => { const src = S.profile(e.name), rel = S.patterns[src.pattern].rel || {};
    S.suggest(e.name).items.forEach(x => { const p = S.profile(x.name).pattern; assert(p === src.pattern || rel[p], e.name + ' -> ' + x.name); }); });
});

test('each reason says what changes with the equipment', () => {
  LIB.forEach(e => S.suggest(e.name).items.forEach(x => {
    assert(x.why.length > 20, x.why);
    if (/^cardio/.test(S.profile(x.name).pattern)) return;
    if (x.eq === S.profile(e.name).eq) assert(/Same equipment/.test(x.why), x.why);
    else assert(/Barbell|Dumbbells|Kettlebell|Band:|Suspension|Machine|machine|Cable|Bodyweight|timed hold/.test(x.why), e.name + ' -> ' + x.name + ': ' + x.why);
  }));
});

test('bench press: Smith, machine, then dumbbell press', () => {
  const r = S.suggest('Bench Press (Barbell)');
  assert.deepStrictEqual(r.items.map(x => x.name), ['Bench Press (Smith Machine)', 'Chest Press (Machine)', 'Bench Press (Dumbbell)']);
  assert(/flat chest press/.test(r.items[0].why) && /rails/.test(r.items[0].why));
  assert(/less weight per hand/.test(r.items[2].why));
  assert.strictEqual(r.gap, null);
});

test('representative cases by movement and equipment', () => {
  const top = n => S.suggest(n).items.map(x => x.name);
  assert(top('Incline Bench Press (Barbell)').every(n => S.profile(n).pattern === 'press-incline'));
  assert(top('Lat Pulldown (Neutral Grip)').every(n => S.profile(n).pattern === 'vpull'));
  assert.strictEqual(S.profile(top('Lat Pulldown (Neutral Grip)')[0]).variant, 'neutral');
  assert(top('Triceps Extension (Cable)').every(n => /tri-overhead|tri-lying/.test(S.profile(n).pattern)), 'overhead triceps stays long-head');
  assert(top('Seated Calf Raise (Machine)').every(n => S.profile(n).pattern === 'calf'));
  assert(top('Romanian Deadlift (Barbell)')[0] === 'Seated Leg Curl (Machine)');
  assert(top('Hip Thrust (Barbell)').every(n => !X.isAvoided(n)));
  assert(top('Treadmill Run').every(n => /^cardio/.test(S.profile(n).pattern)));
  assert(top('Chest-Supported Row (Machine)').every(n => S.profile(n).pattern === 'row'));
  assert.strictEqual(S.profile(top('Chest-Supported Row (Machine)')[0]).variant, 'supported', 'supported rows stay supported');
});

test('routine context: lifts already in the session are skipped; kit you have used ranks up', () => {
  const a = S.suggest('Bench Press (Barbell)', { exclude: ['Bench Press (Smith Machine)'] }).items.map(x => x.name);
  assert(!a.includes('Bench Press (Smith Machine)') && a.length === 3);
  const b = S.suggest('Chest Fly (Dumbbell)').items.map(x => x.name), c = S.suggest('Chest Fly (Dumbbell)', { known: ['Chest Fly (Cable)'] }).items;
  assert(c.find(x => x.name === 'Chest Fly (Cable)').known);
  assert(c.findIndex(x => x.name === 'Chest Fly (Cable)') <= Math.max(0, b.indexOf('Chest Fly (Cable)')));
  const h = S.suggest('Bench Press (Barbell)', { hurt: n => n === 'Bench Press (Smith Machine)' }).items.map(x => x.name);
  assert.notStrictEqual(h[0], 'Bench Press (Smith Machine)');
  const only = S.suggest('Bench Press (Barbell)', { available: n => /Dumbbell/.test(n) }).items.map(x => x.name);
  assert(only.every(n => /Dumbbell/.test(n)));
});

test('custom exercise: no guessing', () => {
  const r = S.suggest('My Weird Machine');
  assert.strictEqual(r.items.length, 0); assert(/no curated swaps/.test(r.gap));
});

test('replacing in the logger clears weights, keeps reps, and labels the scope', () => {
  const R = globalThis.WorkoutLogger.replace;
  const e = { exId: 'bench-press-barbell', unit: 'kg', sets: [{ t: 'n', w: '90', r: '8', done: true, pr: ['w'] }, { t: 'n', w: '90', r: '8', done: false }] };
  R.replaceInDoc(e, 'bench-press-dumbbell');
  assert.strictEqual(e.exId, 'bench-press-dumbbell');
  e.sets.forEach(s => { assert.strictEqual(s.w, ''); assert.strictEqual(s.r, '8'); assert.strictEqual(s.done, false); assert.deepStrictEqual(s.pr, []); });
  R.replaceInDoc(e, 'plank');
  assert.strictEqual(e.sets[0].r, '', 'reps do not carry into a timed hold');
  assert(/This workout only/.test(R.replaceScope('live').line));
  assert(/saved template/.test(R.replaceScope('template').line) && /already logged stay/.test(R.replaceScope('template').line));
  assert(/past workout only/.test(R.replaceScope('edit').line));
});

test('a pick that changes the movement is marked as a trade-off, not like-for-like', () => {
  const r = S.suggest('Romanian Deadlift (Barbell)').items;
  assert(r.every(x => x.relation === 'related'));
  const o = X.options('Romanian Deadlift (Barbell)');
  assert(/^Different movement, same focus\./.test(o[0].reason), o[0].reason);
  assert(!/^Different movement/.test(X.options('Bench Press (Barbell)')[0].reason));
});

test('busy today and "don\'t suggest" hide a pick, keep it in the full list, and can be undone', () => {
  const R = globalThis.WorkoutLogger.replace;
  R.setSubsPref('busy', 'Bench Press (Smith Machine)', true);
  R.setSubsPref('hide', 'Chest Press (Machine)', true);
  assert.deepStrictEqual(R.subsBusyToday(), ['Bench Press (Smith Machine)']);
  const s = globalThis.WorkoutLogger.settings();
  assert.deepStrictEqual(s.subsHidden, ['Chest Press (Machine)']);
  assert.strictEqual(s.subsBusy.date.length, 10, 'busy is dated, so it lapses tomorrow');
  const top = S.suggest('Bench Press (Barbell)', { exclude: R.subsBusyToday().concat(s.subsHidden) }).items.map(x => x.name);
  assert(!top.includes('Bench Press (Smith Machine)') && !top.includes('Chest Press (Machine)') && top.length === 3, top.join());
  R.setSubsPref('busy', 'Bench Press (Smith Machine)', false);
  R.setSubsPref('hide', 'Chest Press (Machine)', false);
  assert.deepStrictEqual(R.subsBusyToday(), []);
  assert.deepStrictEqual(globalThis.WorkoutLogger.settings().subsHidden, []);
});

test('TalktoFit additions: originals rank first, hinges stay out of suggestions', () => {
  ['Hip Hinge Drill', 'Jefferson Curl (Barbell)', 'Superman', 'Hip Press (Suspension)', 'Romanian Deadlift (Band)', 'Pull-Through (Band)', 'Assisted Single-Leg Hinge (Suspension)'].forEach(n => {
    assert(X.isAvoided(n), n); assert(S.profile(n).hinge, n); });
  LIB.filter(e => /^hinge/.test(S.profile(e.name).pattern)).forEach(e => assert(S.profile(e.name).noSuggest, e.name));
  assert(S.suggest('Leg Press (Machine)').items.every(x => !S.profile(x.name).added));
  assert(S.suggest('Row (Band)').items.length === 3);
});
