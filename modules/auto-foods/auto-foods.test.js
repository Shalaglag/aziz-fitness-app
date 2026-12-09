// node --test modules/auto-foods/auto-foods.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const AF = require('./auto-foods.js');
const SD = require('../supps-drinks/supps-drinks.js');

let n = 0;
const uid = () => 'u' + (++n);
const TRAIN = { date: '2026-10-26', today: '2026-10-26', training: true, type: 'training' };
const REST = { date: '2026-10-26', today: '2026-10-26', training: false, type: 'training' };
const day = food => ({ date: '2026-10-26', food: food || [], water: 0, supps: {} });

test('seed writes the two defaults once and never again', () => {
  const p = AF.seed({}, 1);
  assert.deepEqual(Object.keys(p.autoFoods), ['adonis', 'gatorade']);
  assert.equal(p.autoFoodsSeeded, true);
  assert.equal(AF.seed(p), null);
  assert.equal(AF.seed({ autoFoodsSeeded: true }), null, 'deleting every rule must not bring the defaults back');
});

test('due follows the schedule', () => {
  const r = w => ({ id: 'x', when: w });
  assert.equal(AF.due(r('daily'), REST), true);
  assert.equal(AF.due(r('training'), TRAIN), true);
  assert.equal(AF.due(r('training'), REST), false);
  assert.equal(AF.due(r('rest'), REST), true);
  assert.equal(AF.due(r('rest'), TRAIN), false);
  assert.equal(AF.due(r('saturday'), { type: 'saturday', training: true }), true);
  assert.equal(AF.due(r('friday'), { type: 'friday' }), true);
  assert.equal(AF.due(r('friday'), TRAIN), false);
  assert.equal(AF.due(Object.assign(r('daily'), { off: true }), TRAIN), false);
});

test('plan adds due rules as planned rows tagged with the rule id, once', () => {
  const prefs = AF.seed({}, 1);
  const r1 = AF.plan(day(), prefs, TRAIN, { uid });
  assert.equal(r1.changed, true);
  assert.deepEqual(r1.added, ['Adonis Protein Cookie Dough (50 g)', 'Gatorade 1 L']);
  assert.equal(r1.day.food.length, 2);
  assert.ok(r1.day.food.every(f => f.eaten === false), 'pending rows are not eaten');
  assert.equal(r1.day.food[0].auto, 'adonis');
  assert.equal(r1.day.food[1].auto, 'gatorade');
  assert.deepEqual(r1.day.auto, { adonis: 'added', gatorade: 'added' });
  const r2 = AF.plan(r1.day, prefs, TRAIN, { uid });
  assert.equal(r2.changed, false);
  assert.equal(r2.day.food.length, 2, 'a second open adds nothing');
});

test('plan never touches the input and skips rest-day Gatorade', () => {
  const prefs = AF.seed({}, 1);
  const d = day();
  const r = AF.plan(d, prefs, REST, { uid });
  assert.equal(d.food.length, 0);
  assert.deepEqual(r.added, ['Adonis Protein Cookie Dough (50 g)']);
  assert.equal(r.day.auto.gatorade, undefined, 'a rule that is not due stays open for later');
});

test('plan does not back-fill past days', () => {
  const prefs = AF.seed({}, 1);
  const r = AF.plan(day(), prefs, Object.assign({}, TRAIN, { date: '2026-10-20' }), { uid });
  assert.equal(r.changed, false);
  assert.equal(r.day.food.length, 0);
});

test('a food already on the day is claimed, not duplicated', () => {
  const prefs = AF.seed({}, 1);
  const d = day([{ id: 'a', name: 'adonis protein cookie dough (50 g)', slot: 'Fixed', kcal: 192, eaten: true }]);
  const r = AF.plan(d, prefs, REST, { uid });
  assert.equal(r.day.food.length, 1);
  assert.equal(r.day.auto.adonis, 'added');
  assert.deepEqual(r.added, []);
});

test('drink rules go through SuppDrinks.planDrink so the row carries the drink tag', () => {
  const prefs = AF.seed({}, 1);
  const planDrink = (d, key) => SD.planDrink(d, key, prefs, { uid });
  const r = AF.plan(day(), prefs, TRAIN, { uid, planDrink });
  const g = r.day.food.find(f => f.auto === 'gatorade');
  assert.equal(g.slot, 'Drink');
  assert.deepEqual(g.drink, { key: 'gatorade', ml: 1000 });
  assert.equal(g.eaten, false);
  assert.equal(SD.totalFluid(r.day), 0, 'a planned drink is not fluid yet');
  // a drink SuppDrinks already planned is claimed
  const d2 = SD.planDrink(day(), 'gatorade', prefs, { uid }).day;
  const r2 = AF.plan(d2, prefs, TRAIN, { uid, planDrink });
  assert.equal(r2.day.food.filter(f => f.drink).length, 1);
});

test('a drink without a saved label is left for SuppDrinks to ask about', () => {
  const prefs = AF.seed({}, 1);
  prefs.autoFoods.whey = { id: 'whey', name: 'Whey', slot: 'Drink', when: 'daily', drink: 'whey', created: 2 };
  const planDrink = (d, key) => SD.planDrink(d, key, prefs, { uid });
  const r = AF.plan(day(), prefs, REST, { uid, planDrink });
  assert.ok(!r.day.food.some(f => f.auto === 'whey'));
  assert.equal(r.day.auto.whey, undefined);
});

test('removing an auto row marks the day skipped; restore clears it', () => {
  const prefs = AF.seed({}, 1);
  let d = AF.plan(day(), prefs, REST, { uid }).day;
  const row = d.food[0];
  d.food = [];
  d = AF.onRemove(d, row);
  assert.equal(d.auto.adonis, 'skipped');
  assert.equal(AF.plan(d, prefs, REST, { uid }).changed, false, 'skipped is not re-added');
  d = AF.onRestore(d, row);
  assert.equal(d.auto.adonis, 'added');
  assert.equal(AF.onRemove(d, { id: 'z' }), d, 'rows without auto are untouched');
});

test('apply: save, from, toggle, del', () => {
  let prefs = {};
  let r = AF.apply('save', { name: 'ISO100 scoop', slot: 'Extra', kcal: '120', p: '25', c: '2', f: '0.5', when: 'rest', est: true }, prefs, day(), { now: 5 });
  prefs = r.prefs;
  const iso = prefs.autoFoods['iso100-scoop'];
  assert.deepEqual(iso, { id: 'iso100-scoop', name: 'ISO100 scoop', slot: 'Extra', kcal: 120, p: 25, c: 2, f: 0.5, when: 'rest', created: 5, est: true });
  assert.equal(prefs.autoFoodsSeeded, true);
  assert.match(r.toast, /rest days/);
  assert.match(AF.apply('save', { name: '  ' }, prefs, day()).toast, /name/);

  const d = day([{ id: 'k', name: 'Thin khubz, 1 loaf (~57 g)', slot: 'Extra', kcal: 145, p: 7.2, c: 28, f: 0.5, eaten: false, est: true }]);
  r = AF.apply('from', { id: 'k' }, prefs, d);
  prefs = r.prefs;
  const kh = prefs.autoFoods['thin-khubz-1-loaf-57-g'];
  assert.equal(kh.when, 'daily');
  assert.equal(kh.est, true);
  assert.equal(r.day.food[0].auto, kh.id, 'the source row is claimed so it is not added twice today');
  assert.equal(r.day.auto[kh.id], 'added');
  assert.equal(AF.plan(r.day, prefs, REST, { uid }).day.food.length, 2, 'only iso100 is new');
  assert.match(AF.apply('from', { id: 'gone' }, prefs, d).toast, /no longer/);

  r = AF.apply('toggle', { id: kh.id }, prefs, d);
  assert.equal(r.prefs.autoFoods[kh.id].off, true);
  assert.equal(AF.status(r.prefs.autoFoods[kh.id], day(), TRAIN), 'off');
  r = AF.apply('del', { id: kh.id }, r.prefs, d);
  assert.equal(r.prefs.autoFoods[kh.id], undefined);
  assert.deepEqual(AF.apply('nope', {}, prefs, d), {});
});

test('status and html', () => {
  const prefs = AF.seed({}, 1);
  const d = AF.plan(day(), prefs, TRAIN, { uid }).day;
  d.food[0].eaten = true;
  assert.equal(AF.status(prefs.autoFoods.adonis, d, TRAIN), 'eaten');
  assert.equal(AF.status(prefs.autoFoods.gatorade, d, TRAIN), 'planned');
  assert.equal(AF.status(prefs.autoFoods.gatorade, day(), REST), 'not today');
  assert.equal(AF.status(prefs.autoFoods.gatorade, day(), TRAIN), 'due');
  d.food.push({ id: 'x', name: 'Fruit <snack>', slot: 'Snack', kcal: 90 });
  const h = AF.html(prefs.autoFoods, { day: d, training: true, type: 'training', hasDrinks: true });
  assert.match(h, /Repeats automatically/);
  assert.match(h, /data-af="toggle" data-id="adonis"/);
  assert.match(h, /data-af="from" data-id="x"/);
  assert.match(h, /Fruit &lt;snack&gt;/);
  assert.ok(!/Adonis Protein Cookie Dough<\/button>/.test(h), 'rule foods are not offered as chips');
  assert.match(h, /data-form="af-save"/);
  assert.match(h, /Drinks and supplements card/);
  assert.match(AF.html({}, {}), /Nothing repeats yet/);
});

test('adherence counts eaten and skipped per rule', () => {
  const prefs = AF.seed({}, 1);
  const days = {};
  const mk = (iso, st, eaten) => { days[iso] = { date: iso, auto: { adonis: st }, food: st === 'added' ? [{ auto: 'adonis', eaten }] : [] }; };
  mk('2026-10-26', 'added', true); mk('2026-10-25', 'added', false); mk('2026-10-24', 'skipped');
  const a = AF.adherence(iso => days[iso], '2026-10-26', prefs, 7);
  assert.deepEqual(a, [{ id: 'adonis', name: 'Adonis Protein Cookie Dough (50 g)', added: 2, eaten: 1, skipped: 1 }]);
});

test('after a workout: ticks the planned Gatorade once, never twice, and unticking sticks', () => {
  const prefs = AF.seed({}, 1);
  const planned = AF.plan(day(), prefs, TRAIN, { uid }).day;
  const now = new Date('2026-12-08T15:00:00Z');
  assert.equal(AF.afterWorkout(planned, prefs, { uid, now, on: false }).changed, false, 'off: nothing happens');
  const r = AF.afterWorkout(planned, prefs, { uid, now, on: true });
  const g = r.day.food.find(f => f.auto === 'gatorade');
  assert.equal(r.ticked, 'Gatorade 1 L');
  assert.equal(g.eaten, true);
  assert.equal(r.day.food.filter(f => /gatorade/i.test(f.name)).length, 1, 'no second row');
  assert.equal(r.day.food.find(f => f.auto === 'adonis').eaten, false, 'other foods untouched');
  assert.equal(planned.food.find(f => f.auto === 'gatorade').eaten, false, 'input not mutated');
  // he unticks it, then finishes a second workout the same day: stays unticked
  g.eaten = false;
  assert.equal(AF.afterWorkout(r.day, prefs, { uid, now, on: true }).changed, false);
});

test('after a workout: already ticked by hand, removed, rule off or deleted are left alone', () => {
  const prefs = AF.seed({}, 1);
  const planned = AF.plan(day(), prefs, TRAIN, { uid }).day;
  const hand = JSON.parse(JSON.stringify(planned)); hand.food.find(f => f.auto === 'gatorade').eaten = true;
  const r = AF.afterWorkout(hand, prefs, { uid, on: true });
  assert.equal(r.ticked, null);
  assert.equal(r.day.food.filter(f => f.eaten).length, 1, 'not counted twice');
  const gone = AF.onRemove(Object.assign({}, planned, { food: planned.food.filter(f => f.auto !== 'gatorade') }), { auto: 'gatorade' });
  assert.equal(AF.afterWorkout(gone, prefs, { uid, on: true }).changed, false, 'removed today stays removed');
  const off = Object.assign({}, prefs, { autoFoods: AF.toggle(prefs.autoFoods, 'gatorade') });
  assert.equal(AF.afterWorkout(planned, off, { uid, on: true }).changed, false);
  const del = Object.assign({}, prefs, { autoFoods: AF.remove(prefs.autoFoods, 'gatorade') });
  assert.equal(AF.afterWorkout(planned, del, { uid, on: true }).changed, false);
});

test('after a workout: no row yet (workout on a rest day) adds one ticked', () => {
  const prefs = AF.seed({}, 1);
  const r = AF.afterWorkout(day(), prefs, { uid, on: true });
  const rows = r.day.food.filter(f => f.auto === 'gatorade');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eaten, true);
  assert.equal(rows[0].kcal, 240);
  assert.equal(r.day.auto.gatorade, 'added');
  assert.equal(AF.plan(r.day, prefs, TRAIN, { uid }).day.food.filter(f => f.auto === 'gatorade').length, 1, 'plan does not add another');
});

test('after a workout: on by default only for someone who has ticked Gatorade before', () => {
  const prefs = AF.seed({}, 1);
  const never = { a: { food: [{ name: 'Gatorade 1 L', drink: { key: 'gatorade' }, eaten: false }] } };
  const used = { a: { food: [{ name: 'Gatorade 1 L', drink: { key: 'gatorade' }, eaten: true }] } };
  assert.equal(AF.afterWorkoutOn(prefs, never), false);
  assert.equal(AF.afterWorkoutOn(prefs, used), true);
  assert.equal(AF.afterWorkoutOn(Object.assign({}, prefs, { autoFoodsAfterWorkout: false }), used), false);
  assert.equal(AF.afterWorkoutOn(Object.assign({}, prefs, { autoFoodsAfterWorkout: true }), never), true);
  assert.equal(AF.afterWorkoutOn({ autoFoodsAfterWorkout: true }, used), false, 'no Gatorade rule, nothing to tick');
});

test('retire: the rule goes, unticked auto rows from the given date go, everything else stays', () => {
  const prefs = AF.seed({ dislikes: ['tuna'] }, 1);
  const mk = (date, eaten) => { const d = AF.plan({ date, food: [{ id: 'm' + date, name: 'Chicken Majboos', slot: 'Meal 1', kcal: 600, p: 60, c: 60, f: 12, eaten: true }] }, prefs, TRAIN, { uid }).day; d.food.find(f => f.auto === 'adonis').eaten = eaten; return d; };
  const days = { '2026-12-07': mk('2026-12-07', true), '2026-12-08': mk('2026-12-08', false), '2026-12-09': mk('2026-12-09', false), '2026-12-10': mk('2026-12-10', true) };
  const before = JSON.stringify(days);
  const r = AF.retire(prefs, days, 'adonis', '2026-12-09');
  assert.equal(JSON.stringify(days), before, 'input untouched');
  assert.equal(r.prefs.autoFoods.adonis, undefined);
  assert.ok(r.prefs.autoFoods.gatorade, 'other rules stay');
  assert.deepEqual(r.prefs.dislikes, ['tuna']);
  assert.equal(r.prefs.autoFoodsSeeded, true, 'defaults do not come back');
  assert.deepEqual(Object.keys(r.days), ['2026-12-09'], 'only the day with an unticked row from that date on');
  const d9 = r.days['2026-12-09'];
  assert.equal(d9.food.some(f => f.auto === 'adonis'), false);
  assert.equal(d9.food.filter(f => f.auto === 'gatorade').length, 1);
  assert.equal(d9.food.some(f => f.name === 'Chicken Majboos' && f.eaten), true);
  assert.equal(d9.auto.adonis, 'skipped');
  // nothing is planned again afterwards, and a second run changes nothing
  assert.equal(AF.plan(d9, r.prefs, TRAIN, { uid }).changed, false);
  assert.equal(AF.plan({ date: '2026-12-11', food: [] }, r.prefs, TRAIN, { uid }).day.food.some(f => /Adonis/.test(f.name)), false);
  assert.equal(AF.retire(r.prefs, Object.assign({}, days, r.days), 'adonis', '2026-12-09').changed, false);
  assert.equal(AF.active(prefs, 'adonis'), true);
  assert.equal(AF.active(r.prefs, 'adonis'), false);
  assert.equal(AF.active({ autoFoods: AF.toggle(prefs.autoFoods, 'adonis') }, 'adonis'), false);
});

test('edit: a rule is changed in place and keeps its id, drink and on/off', () => {
  const prefs = AF.seed({}, 1);
  assert.equal(AF.apply('edit', { id: 'adonis' }, prefs).edit, 'adonis');
  assert.equal(AF.apply('edit', { id: '' }, prefs).edit, null);
  const r = AF.apply('save', { id: 'adonis', name: 'Legendary Pastry Strawberry (61 g)', slot: 'Snack', kcal: 180, p: 20, c: 22, f: 9, when: 'training' }, prefs);
  assert.deepEqual(Object.keys(r.prefs.autoFoods).sort(), ['adonis', 'gatorade']);
  const a = r.prefs.autoFoods.adonis;
  assert.equal(a.name, 'Legendary Pastry Strawberry (61 g)');
  assert.equal(a.kcal, 180); assert.equal(a.when, 'training'); assert.equal(a.slot, 'Snack'); assert.equal(a.created, 1);
  const g = AF.apply('save', { id: 'gatorade', name: 'Gatorade Zero 1 L', slot: 'Extra', kcal: 10, when: 'daily' }, prefs).prefs.autoFoods.gatorade;
  assert.equal(g.drink, 'gatorade'); assert.equal(g.slot, 'Drink'); assert.equal(g.kcal, 10);
  const h = AF.html(prefs.autoFoods, { edit: 'adonis' });
  assert.match(h, /id="afId" value="adonis"/); assert.match(h, /Save changes/); assert.match(h, /value="192"/);
  assert.doesNotMatch(AF.html(prefs.autoFoods, {}), /afId/);
});
