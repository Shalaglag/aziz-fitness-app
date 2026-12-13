// Run: node --test modules/food-stock/food-stock.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const FS = require("./food-stock.js");
const items = [{ key: "legchips", name: "Legendary Protein Chips Nacho Cheese (36 g bag)" }, { key: "iso", name: "ISO100 scoop (water)" }];
const row = (name, eaten = true) => ({ name, eaten });
const days = {
  "2026-12-10": { food: [row(items[0].name), row(items[0].name)] },
  "2026-12-11": { food: [row(items[0].name), row(items[0].name, false)] },
  "2026-12-12": { food: [row(items[0].name)] },
};
test("counts eaten packs since saving, skips the ones already eaten that day, warns when low", () => {
  const st = FS.save({}, "legchips", "6", days, items[0].name, "2026-12-10");
  assert.deepEqual(st.legchips, { n: 6, since: "2026-12-10", used0: 2 });
  const l = FS.status(days, items, st, "2026-12-12");
  assert.equal(l.length, 1);
  assert.equal(l[0].left, 4); assert.equal(l[0].low, false);
  const l2 = FS.status(days, items, FS.save({}, "legchips", "2", days, items[0].name, "2026-12-12"), "2026-12-12");
  assert.equal(l2[0].left, 2); assert.equal(l2[0].low, true);
  assert.match(FS.lowText(l2), /Protein Chips Nacho Cheese: 2 left/);
  assert.equal(FS.save(st, "legchips", "", days, "", "2026-12-12").legchips, undefined);
  assert.equal(FS.save({}, "x", "abc", days, "", "2026-12-12"), null);
  const h = FS.html(l2, items);
  assert.ok(h.includes("fs-warn") && h.includes('data-k="iso"') && h.includes("Not tracked"));
});
