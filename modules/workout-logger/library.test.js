// Run: node --test modules/workout-logger/library.test.js
// The exercise library and its TalktoFit pairing (talktofit-map.json, used to attach the 3D demos).
const test = require('node:test');
const assert = require('assert');
global.window = global;
require('./workout-logger.js');
const map = require('./talktofit-map.json');
const LIB = window.WorkoutLogger.library, all = Object.values(LIB);
const PARTS = ['Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Forearms', 'Quads', 'Hamstrings', 'Glutes', 'Adductors', 'Calves', 'Core', 'Mobility', 'Cardio', 'Other'];
const CATS = ['Barbell', 'Dumbbell', 'Kettlebell', 'Machine', 'Plate-loaded', 'Smith machine', 'Cable', 'Band', 'Suspension', 'Bodyweight', 'Assisted', 'Reps only', 'Duration', 'Cardio'];

test('every exercise has a known body part and equipment, and names are unique', () => {
  all.forEach(e => { assert(PARTS.includes(e.part), e.name); assert(CATS.includes(e.cat), e.name); });
  assert.strictEqual(new Set(all.map(e => e.name.toLowerCase().replace(/[^a-z0-9]/g, ''))).size, all.length);
});

test('the TalktoFit map covers its 680 exercises once each and only names real Mizan ids', () => {
  const t = Object.values(map.added).concat(Object.keys(map.already));
  assert.strictEqual(t.length, 680); assert.strictEqual(new Set(t).size, 680);
  Object.keys(map.added).concat(Object.values(map.already)).forEach(id => assert(LIB[id], id));
  assert.deepStrictEqual(all.filter(e => e.added).map(e => e.id).sort(), Object.keys(map.added).sort());
});
