// Run: node --test modules/daily-nudges/daily-nudges.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const DN = require("./daily-nudges.js");

const s = { on: true, meals: { "Meal 1": "15:00", "Meal 2": "21:30" }, workout: true, stock: true };
const now = new Date(2026, 11, 13, 12, 0);   // Sun Dec 13, noon
const docs = { days: { "2026-12-13": { food: [{ slot: "Meal 1", eaten: true }, { slot: "Meal 2", eaten: false }] } } };

test("a logged meal has no nudge, an unlogged one does, past times are skipped", () => {
  const l = DN.plan(docs, s, now, {});
  const today = l.filter(n => n.date === "2026-12-13");
  assert.deepEqual(today.map(n => n.slot), ["Meal 2"]);   // planned (unticked) Meal 2 still nudges
  assert.equal(l.filter(n => n.kind === "meal").length, 5);  // + 2 a day for the next 2 days
  assert.equal(today[0].actionTypeId, "mizan_meal");
  assert.equal(l[0].id, DN.BASE_ID);
  const late = DN.plan(docs, s, new Date(2026, 11, 13, 22, 0), {});
  assert.ok(!late.some(n => n.date === "2026-12-13"));
});

test("workout nudge 90 min after training time unless a workout was started; stock line at 10:00", () => {
  const c = { trainTime: d => d === "2026-12-13" || d === "2026-12-14" ? "15:30" : null, workedOut: d => d === "2026-12-14", lowStock: () => "Creatine: about 3 days left. Time to reorder." };
  const l = DN.plan(docs, s, now, c);
  const w = l.filter(n => n.kind === "workout");
  assert.equal(w.length, 1); assert.equal(w[0].at.getHours(), 17); assert.equal(w[0].date, "2026-12-13");
  const st = l.find(n => n.kind === "stock");
  assert.equal(st.date, "2026-12-14"); assert.equal(st.at.getHours(), 10);
  assert.deepEqual(DN.plan(docs, { ...s, on: false }, now, c), []);
  assert.equal(DN.plan(docs, { ...s, workout: false, stock: false }, now, c).filter(n => n.kind !== "meal").length, 0);
});

test("sync schedules through LocalNotifications and Same as yesterday calls back", async () => {
  const calls = [];
  const fake = { checkPermissions: async () => ({ display: "granted" }), requestPermissions: async () => ({ display: "granted" }), createChannel: async () => {}, registerActionTypes: async o => calls.push(["types", o]), cancel: async () => {}, schedule: async o => calls.push(["schedule", o]) };
  DN._setPlugin(fake);
  const store = {}; global.localStorage = { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } };
  DN.save({ on: true, meals: { "Meal 2": "21:30" } });
  let same = null;
  DN._setCtx({ docs: () => docs, sameAsYesterday: (d, sl) => { same = [d, sl]; return "ok"; }, toast: () => {} });
  assert.equal(await DN.sync(true), true);
  const sch = calls.find(c => c[0] === "schedule")[1].notifications;
  assert.ok(sch.length >= 1 && sch[0].extra.slot === "Meal 2" && sch[0].actionTypeId === "mizan_meal");
  assert.ok(DN.onAction({ actionId: "same", notification: { extra: sch[0].extra } }));
  assert.deepEqual(same, [sch[0].extra.date, "Meal 2"]);
  assert.ok(DN.html().includes("Same as yesterday"));
  delete global.localStorage; DN._setPlugin(undefined);
});

test("round 2: water pace, supplement times with Took it, bedtime", () => {
  const s2 = { ...DN.settings(), on: true, meals: {}, workout: false, stock: false, water: true, waterAt: "15:00", supps: true, bed: true, wake: "07:00", sleepH: 8 };
  const c = { waterGoal: () => 3000, waterNow: d => d === "2026-12-13" ? 1000 : 2000,
    suppPlan: d => [{ key: "creatine", name: "Creatine", dose: "5 g", time: "14:00", with: "with Meal 1", done: d === "2026-12-14" }, { key: "mag", name: "Magnesium", time: "22:30" }] };
  const l = DN.plan({}, s2, now, c);
  const w = l.filter(n => n.kind === "water");
  assert.deepEqual(w.map(n => n.date), ["2026-12-13"]);      // later days already have 2.0 of 3.0 L in this fake
  assert.match(w[0].body, /1\.0 of 3\.0 L/);
  const sp = l.filter(n => n.kind === "supp");
  assert.ok(sp.some(n => n.key === "creatine" && n.date === "2026-12-13" && n.actionTypeId === "mizan_supp"));
  assert.ok(!sp.some(n => n.key === "creatine" && n.date === "2026-12-14"), "already ticked");
  const bed = l.find(n => n.kind === "bed" && n.date === "2026-12-13");
  assert.equal(bed.title, "Bed by 23:00"); assert.equal(bed.at.getHours(), 22); assert.equal(bed.at.getMinutes(), 30);
  let got = null;
  DN._setCtx({ suppAction: (d, k, a) => { got = [d, k, a]; return "ok"; }, toast: () => {} });
  DN.onAction({ actionId: "took", notification: { extra: { mizan: "nudge", kind: "supp", date: "2026-12-13", key: "creatine" } } });
  assert.deepEqual(got, ["2026-12-13", "creatine", "took"]);
});
