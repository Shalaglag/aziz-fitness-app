// Run: node --test modules/warmup-cooldown/warmup-cooldown.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const WC = require("./warmup-cooldown.js");
test("leg day gets leg moves first, about 5 minutes, cool-down is stretches", () => {
  const w = WC.plan(["Quads", "Hamstrings", "Glutes", "Core"], "warm");
  assert.equal(w[0].name.startsWith("Easy cardio"), true);
  assert.ok(w.some(m => /squats/.test(m.name)));
  assert.ok(!w.some(m => /chest/i.test(m.name)));
  assert.ok(w.reduce((s, m) => s + m.sec, 0) <= 330);
  assert.ok(WC.plan(["Chest"], "cool").some(m => /chest stretch/i.test(m.name)));
  assert.deepEqual(WC.areas([]), ["upper", "back", "legs"]);
});
test("timer follows startedAt, Next move skips ahead, html shows the live move", () => {
  const parts = ["Chest", "Triceps"], t0 = 1e12;
  let s = WC.handle({ dataset: { wc: "start" } }, { mode: "warm" }, parts, t0);
  const list = WC.plan(parts, "warm");
  let h = WC.html(parts, s, t0 + 10000);
  assert.ok(h.includes('id="wcLive"') && h.includes(list[0].name) && h.includes("1:20"));
  s = WC.handle({ dataset: { wc: "skip" } }, s, parts, t0 + 10000);
  h = WC.html(parts, s, t0 + 10000);
  assert.ok(h.includes("<b>" + list[1].name));
  assert.ok(WC.html(parts, s, t0 + 1e7).includes("Done."));
  assert.deepEqual(WC.handle({ dataset: { wc: "mode", m: "cool" } }, s, parts), { mode: "cool" });
});
