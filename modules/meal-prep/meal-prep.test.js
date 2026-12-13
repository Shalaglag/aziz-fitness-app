// Run: node --test modules/meal-prep/meal-prep.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const MP = require("./meal-prep.js");
const rc = { id: "r1", name: "Chicken rice", servings: 4, ingredients: [{ name: "Chicken" }] };
const per = { kcal: 550, p: 48, c: 60, f: 10, g: 400 };
test("portions spread over days, Fridays skipped, two a day when asked", () => {
  assert.deepEqual(MP.dates("2026-12-17", 3, { skipFri: true }), ["2026-12-17", "2026-12-19", "2026-12-20"]);   // Dec 18 is a Friday
  assert.deepEqual(MP.dates("2026-12-14", 3, { perDay: 2 }), ["2026-12-14", "2026-12-14", "2026-12-15"]);
});
test("apply adds planned rows tagged with the recipe and keeps existing food", () => {
  const days = { "2026-12-14": { date: "2026-12-14", food: [{ name: "Eggs", eaten: true }] } };
  const r = MP.apply(days, rc, per, { portions: "2", start: "2026-12-14", slot: "Meal 2" }, () => "x");
  assert.equal(r.count, 2);
  const d = r.changed["2026-12-14"].food;
  assert.equal(d.length, 2); assert.equal(d[1].eaten, false); assert.equal(d[1].slot, "Meal 2"); assert.equal(d[1].src.id, "recipe:r1"); assert.equal(d[1].kcal, 550);
  assert.equal(days["2026-12-14"].food.length, 1, "input untouched");
  const h = MP.html({ r1: rc }, {}, { today: "2026-12-13", perServing: () => per });
  assert.ok(h.includes("Plan 4 portions") && h.includes("550"));
  assert.ok(MP.html({}, {}, {}).includes("Save a recipe first"));
});
