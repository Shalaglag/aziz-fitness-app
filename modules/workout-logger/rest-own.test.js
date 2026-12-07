// Run: node --test modules/workout-logger/rest-own.test.js
// Rest times saved on exercises (program templates, "Use this every time", one set's own time) win over the two
// Settings times. Settings lists them and can put every exercise back on the Settings times without touching sets.
const test = require('node:test');
const assert = require('assert');
require('./workout-logger.js');
const { restOwnIds, clearRestIn, setRestOf } = globalThis.WorkoutLogger;

const tpls = () => ({
  a: { id: 'a', exercises: [{ exId: 'bench', rest: 180, sets: [{ t: 'n', w: 80, r: 8 }] }, { exId: 'curl', sets: [{ t: 'n', w: 12, r: 10, rest: 45 }, { t: 'n', w: 12, r: 10 }] }, { exId: 'fly', sets: [{ t: 'n' }] }] },
  b: { id: 'b', exercises: [{ exId: 'bench', rest: 180, sets: [] }] }
});

test('lists each exercise with its own rest once: template, set, saved default, live workout', () => {
  const ids = restOwnIds(tpls(), { row: { id: 'row', rest: 120 }, dip: { id: 'dip', memo: 'x' } }, { exercises: [{ exId: 'squat', rest: -1, sets: [] }] });
  assert.deepStrictEqual(ids.sort(), ['bench', 'curl', 'row', 'squat']);
});

test('nothing saved: nothing listed', () => {
  assert.deepStrictEqual(restOwnIds({ a: { exercises: [{ exId: 'fly', sets: [{ t: 'n' }] }] } }, {}, null), []);
});

test('clearing removes only the rest times; weights, reps and set types stay', () => {
  const t = tpls().a, before = JSON.parse(JSON.stringify(t));
  assert.strictEqual(clearRestIn(t.exercises), true);
  assert.strictEqual(t.exercises[0].rest, undefined);
  assert.strictEqual(t.exercises[1].sets[0].rest, undefined);
  before.exercises.forEach(e => { delete e.rest; e.sets.forEach(s => delete s.rest); });
  assert.deepStrictEqual(t, before);
  assert.strictEqual(clearRestIn(t.exercises), false, 'second run changes nothing');
  assert.deepStrictEqual(restOwnIds({ a: t }, {}, null), []);
});
