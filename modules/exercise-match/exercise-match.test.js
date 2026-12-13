// node --test modules/exercise-match/exercise-match.test.js
const test = require('node:test'), assert = require('node:assert');
const path = require('path'), fs = require('fs');
const ROOT = path.join(__dirname, '../..');
global.EXERCISE_MATCH = JSON.parse(fs.readFileSync(path.join(__dirname, 'exercise-match.json'), 'utf8'));
global.ExerciseSwap = require('../exercise-swap/exercise-swap.js');
const M = require('./exercise-match.js');
const RX = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/3d/rx/recipes.json'), 'utf8'));
const X3 = JSON.parse(fs.readFileSync(path.join(ROOT, 'modules/exercise-3d/exercises.json'), 'utf8'));

const has = id => !!RX[id];

test('data: every app 3D demo has muscles from the vocabulary', () => {
  for (const id of Object.keys(RX)) assert.ok(M.data()[id], 'no muscle row for ' + id);
  const kinds = new Set(['Barbell', 'Dumbbell', 'Cable', 'Machine', 'Smith machine', 'Plate-loaded', 'Plate', 'Kettlebell', 'Bodyweight', 'Cardio']);
  for (const [id, r] of Object.entries(M.data())) {
    assert.ok(r[0].length, id + ' has no main muscle'); assert.ok(kinds.has(r[2]), id + ' equipment ' + r[2]);
    for (const m of r[0].concat(r[1])) assert.ok(/^[a-z_]+$/.test(m), id + ' ' + m);
  }
});

test('similar: same muscles, one per equipment kind, never a hip hinge, only ids with a demo', () => {
  for (const id of Object.keys(RX)) {
    const l = M.similar(id, { has, name: k => RX[k].name });
    assert.ok(l.length <= 4);
    assert.strictEqual(new Set(l.map(x => x.equip)).size, l.length, id + ' repeats equipment');
    for (const x of l) {
      assert.ok(has(x.id) && x.id !== id && x.match >= 80, id + ' -> ' + x.id);
      assert.ok(!global.ExerciseSwap.isAvoided(RX[x.id].name), id + ' suggests hinge ' + x.id);
    }
  }
  const b = M.similar('bench-press-barbell', { has }).map(x => x.id);
  assert.ok(b.includes('bench-press-dumbbell') && b.includes('chest-press-machine'), b.join());
  assert.ok(!M.similar('bench-press-barbell', { has }).some(x => x.equip === 'Barbell'), 'other equipment first');
  assert.deepStrictEqual(M.similar('squat-barbell', { has }).slice(0, 2).map(x => x.id), ['squat-dumbbell', 'squat-smith-machine']);
});

test('warmup: matched to the day, demos exist, no hinges', () => {
  const push = M.warmup(['bench-press-barbell', 'incline-bench-press-dumbbell', 'lateral-raise-cable', 'triceps-rope-pushdown-cable'], { has });
  assert.deepStrictEqual(push.groups, ['chest and triceps', 'shoulders']);
  assert.strictEqual(push.cardio.id, 'elliptical'); assert.strictEqual(push.ramp, 'bench-press-barbell');
  assert.ok(push.moves.some(m => m.id === 'incline-push-up'));
  const legs = M.warmup(['squat-barbell', 'leg-press-machine', 'leg-extension-machine'], { has });
  assert.strictEqual(legs.cardio.id, 'stationary-bike'); assert.ok(legs.moves.every(m => m.for === 'legs'));
  const pull = M.warmup(['lat-pulldown-wide-grip-cable', 'seated-row-cable', 'bicep-curl-dumbbell'], { has });
  assert.strictEqual(pull.groups[0], 'back and biceps'); assert.strictEqual(pull.cardio.id, 'rowing-machine');
  assert.strictEqual(M.warmup(['treadmill-run'], { has }), null);
  assert.strictEqual(M.warmup(['bench-press-barbell'], { has, weighted: () => false }).ramp, null);
  for (const g of Object.keys(M.WARM.prep)) for (const [id] of M.WARM.prep[g]) { assert.ok(has(id), id + ' has no demo'); assert.ok(!global.ExerciseSwap.isAvoided(RX[id].name), id); }
  for (const id of Object.values(M.WARM.cardio)) assert.ok(has(id), id);
});

test('warmupHtml: one demo card per step with its own tag, ramp line, nothing without a match', () => {
  const anim = { has, cardHtml: (id, cls, o) => '<div class="ea-card ' + cls + '" data-ea="' + id + '">' + o.tag + '</div>' };
  global.Exercise3D = { has };
  const h = M.warmupHtml(['bench-press-barbell', 'lateral-raise-cable'], { anim, name: id => RX[id].name });
  assert.ok(h.startsWith('<details class="wu"'));
  assert.ok(h.includes('data-ea="elliptical"') && h.includes('Warm-up 1 of'));
  assert.ok(h.includes('Ramp-up sets · Bench Press (Barbell)'));
  assert.strictEqual(M.warmupHtml(['running-outdoor'], { anim }), '');
  delete global.Exercise3D;
});

test('tempo guide data: one letter per tempo segment, lift and return both present', () => {
  for (const [id, code] of Object.entries(X3.tempo || {})) {
    if (code === 'static') continue;
    assert.ok(RX[id], id); assert.strictEqual(code.length, RX[id].tempo.length, id);
    assert.ok(/^[udhm]+$/.test(code), id);
    if (/[ud]/.test(code)) assert.ok(code.includes('u') && code.includes('d'), id + ' ' + code);
  }
  assert.ok(Object.keys(X3.tempo).length > 290);
  assert.strictEqual(X3.tempo['bench-press-barbell'], 'hdhuh');
});
