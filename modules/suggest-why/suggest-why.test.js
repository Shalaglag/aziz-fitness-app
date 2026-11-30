// Run: node --test modules/suggest-why/suggest-why.test.js
// Disposable fixtures only; each explainer is fed the REAL module's result so the evidence matches its rule.
const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("./suggest-why.js");
const { EffortDeload } = require("../effort-deload/effort-deload.js");
const { BudgetRecovery } = require("../budget-recovery/budget-recovery.js");
const ProteinGap = require("../protein-gap/protein-gap.js");
const { BreakRamp } = require("../break-ramp/break-ramp.js");

const add = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

test("ignore: key stays hidden through its last day, then comes back; expired keys are dropped", () => {
  let s = W.ignore({}, "a", "2026-11-10", 7);
  assert.equal(s.a, "2026-11-16");
  assert.equal(W.isIgnored(s, "a", "2026-11-16"), true);
  assert.equal(W.isIgnored(s, "a", "2026-11-17"), false);
  assert.equal(W.isIgnored(s, "b", "2026-11-10"), false);
  s = W.ignore(s, "b", "2026-11-20", 1);
  assert.deepEqual(Object.keys(s), ["b"]);
});

test("handle reads the ignore button", () => {
  const html = W.ignoreBtn("protein:2026-11-10:30", 1);
  assert.match(html, /data-sw-ignore="protein:2026-11-10:30"/);
  const el = { closest: () => ({ dataset: { swIgnore: "x", swDays: "3" } }) };
  assert.deepEqual(W.handle(el, {}, "2026-11-10"), { x: "2026-11-12" });
  assert.equal(W.handle({ closest: () => null }, {}, "2026-11-10"), null);
});

test("block escapes text and renders nothing for null", () => {
  assert.equal(W.block(null), "");
  const h = W.block({ key: "k", because: ["<b>x</b>"], data: [["a", "1"]], rule: "r" }, { buttons: W.ignoreBtn("k", 1) });
  assert.match(h, /<details class="sw" data-sw-key="k">/);
  assert.match(h, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(h, /Ignoring never changes your targets/);
  assert.match(h, /data-sw-ignore="k"/);
});

test("deload: lists each week's sessions and effort, and every lift's change", () => {
  const today = "2026-11-21";
  const workouts = {};
  const put = (n, effort, w) => { const d = add(today, -n); workouts[d] = { date: d, effort, sets: { "Bench": [{ w, r: 8 }], "Row": [{ w, r: 10 }] } }; };
  [30, 25].forEach(n => put(n, 6, 80));          // prior best
  put(18, 6, 80); put(16, 6, 80);                 // week A
  put(12, 7.5, 80); put(9, 7.5, 80);              // week B
  put(5, 8.5, 80); put(2, 8.5, 80);               // week C
  const res = EffortDeload.analyze(workouts, { today });
  assert.equal(res.nudge, true);
  const x = W.deload(res);
  assert.equal(x.because.length, 4);
  assert.match(x.because[0], /2 workouts, 2 rated, average effort 6\/10/);
  assert.match(x.because[3], /0 of 2 lifts/);
  assert.deepEqual(x.data.map(r => r[0]).sort(), ["Bench", "Row"]);
  assert.equal(W.deload({ nudge: false }), null);
});

test("budget: eaten vs target, surplus and the exact spread days", () => {
  const d = "2026-10-26";
  const p = BudgetRecovery.plan(d, { [d]: { date: d, food: [{ kcal: 2300, eaten: true }, { kcal: 400, eaten: false }] } });
  const x = W.budget(p, { floor: 1850 });
  assert.match(x.because[0], /2,300 kcal from food ticked as eaten, against that day's target of 2,000/);
  assert.match(x.because[1], /300 kcal over/);
  assert.match(x.because[2], /−100/);
  assert.match(x.rule, /never below 1,850/);
  assert.equal(W.budget({ reason: "small" }), null);
});

test("protein: totals, gap, pick and skipped dislikes; 'met' gives nothing", () => {
  const food = [{ kcal: 900, p: 70, eaten: true }, { kcal: 500, p: 40, eaten: false }];
  const res = ProteinGap.suggest(food, { dislikes: ["milk"], targets: { kcal: 2000, proteinMin: 160, proteinMax: 170 } });
  const x = W.protein(res, { date: "2026-11-10", proteinMin: 160, items: 2 });
  assert.match(x.because[0], /2 food items .*110 g protein, 1,400 kcal/);
  assert.match(x.because[1], /50 g is missing\. 600 kcal are left under 2,000/);
  assert.ok(x.because.some(t => /^Picked: /.test(t)));
  assert.ok(x.because.some(t => /Low-fat milk/.test(t)));
  assert.equal(x.key, "protein:2026-11-10:50");
  assert.equal(W.protein({ status: "met" }), null);
});

test("plan check: window, estimate and current vs proposed", () => {
  const R = { status: "ready", window: { from: "2026-11-01", to: "2026-11-14", days: 14, foodDays: 12, weighIns: 10 }, estimate: { kcal: 2600, lo: 2450, hi: 2750, trendNow: 88.2, rateKgWk: 0.6 }, proposed: { kcal: 2150 }, currentKcal: 2000, delta: 150 };
  const x = W.planCheck(R);
  assert.match(x.because[0], /food logged on 12 of 14 days, 10 weigh-ins/);
  assert.match(x.because[2], /2,150 kcal, vs 2,000 now \(\+150\)/);
  assert.equal(W.planCheck({ status: "waiting" }), null);
});

test("break ramp: last date, days off, pre-break and today's sets", () => {
  const today = "2026-11-20";
  const h = [{ date: "2026-11-05", sets: [{ w: 100, r: 5 }, { w: 100, r: 5 }] }, { date: "2026-11-01", sets: [{ w: 97.5, r: 5 }] }];
  const p = BreakRamp.plan(h, { today, step: 2.5 });
  assert.equal(p.ramp, true);
  const x = W.breakRamp([{ name: "Squat", ...p }], "kg");
  assert.match(x.because[0], /Squat: last done .*5 Nov.*\(15 days off\) with 100×5, 100×5 kg\. Today 90%: 90×5, 90×5 kg, session 1 of 2/);
  assert.equal(W.breakRamp([{ name: "x", ramp: false }]), null);
});

test("diet break and recovery explainers", () => {
  const x = W.dietBreak({ today: "2026-11-20", early: { loss: 0.1, avgKcal: 2010 }, weekInBlock: 9, kgNow: 90, cutKcal: 2000 });
  assert.match(x.because[1], /0.1 kg lost; under 0.2 kg/);
  assert.equal(W.dietBreak({ early: null }), null);
  const r = W.recovery({ id: "sleep", title: "Short sleep", text: "Sleep under 6 h on 3 of 5 nights.", evidence: ["Mon 5.2 h", "Tue 5.5 h"] });
  assert.deepEqual(r.because, ["Mon 5.2 h", "Tue 5.5 h"]);
  assert.match(r.key, /^rf:sleep:/);
});
