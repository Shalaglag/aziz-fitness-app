// Run: node --test modules/grocery-list/grocery-list.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const GL = require("./grocery-list.js");

const docs = {
  days: {
    "2026-12-13": { food: [{ name: "Chicken breast · 200 g", grams: 200, kcal: 330, slot: "Meal 1", eaten: true }] },
    "2026-12-14": { food: [
      { name: "Chicken breast · 250 g", grams: 250, kcal: 410, slot: "Meal 1", eaten: false },
      { name: "Greek yogurt (Almarai) · 1 cup", kcal: 150, slot: "Snack", eaten: false },
      { name: "Oat bowl · 1 serving", kcal: 300, slot: "Meal 2", eaten: false, src: { kind: "recipe", id: "recipe:r1" } },
    ] },
    "2026-12-15": { food: [{ name: "chicken breast · 300 g", grams: 300, kcal: 495, slot: "Meal 1", eaten: false }] },
    "2026-12-30": { food: [{ name: "Far away · 1", eaten: false }] },
  },
  recipes: { r1: { id: "r1", servings: 2, ingredients: [
    { name: "Oats", qty: { g: 160 }, nutrients: { kcal: 600 } },
    { name: "Milk", qty: { ml: 400 }, nutrients: { kcal: 0 } },
  ] } },
};

test("sums planned food by name across days, skips eaten rows and days outside the range", () => {
  const l = GL.build(docs, { from: "2026-12-13", to: "2026-12-19" });
  const chicken = l.items.find(i => i.key === "chicken breast");
  assert.equal(chicken.g, 550); assert.equal(chicken.meals, 2); assert.equal(chicken.text, "550 g");
  assert.ok(l.items.find(i => i.name === "Greek yogurt (Almarai)").text.includes("1 serving"));
  assert.ok(!l.items.some(i => i.name === "Far away"));
  assert.equal(l.days, 2);
});

test("a recipe row becomes its ingredients, scaled by calories", () => {
  const l = GL.build(docs, { from: "2026-12-14", to: "2026-12-14" });
  assert.equal(l.items.find(i => i.name === "Oats").g, 80);   // 300 of 600 kcal = half
  assert.equal(l.items.find(i => i.name === "Milk").ml, 200);
});

test("ticks, extras and share text", () => {
  const l = GL.build(docs, { from: "2026-12-14", to: "2026-12-15" });
  let s = GL.apply("tick", { key: "chicken breast" }, {});
  s = GL.apply("add", { name: "Eggs" }, s); s = GL.apply("add", { name: "eggs" }, s);
  assert.deepEqual(s.extra, ["Eggs"]);
  const t = GL.text(l, s);
  assert.ok(!t.includes("Chicken")); assert.ok(t.includes("☐ Eggs")); assert.ok(t.includes("☐ Oats — 80 g"));
  const h = GL.html(l, s, { span: 7 });
  assert.ok(h.includes('data-gl="untick"')); assert.ok(h.includes("Share list (4)"));
  s = GL.apply("rmextra", { key: "x:eggs" }, s); assert.deepEqual(s.extra, []);
  assert.equal(GL.apply("span", { n: "3" }, s).span, 3);
  assert.ok(GL.html({ items: [] }, {}).includes("Nothing planned yet"));
});
