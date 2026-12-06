// node --test modules/weekly-summary/weekly-summary.test.js
process.env.TZ = "Asia/Kuwait";
const test = require("node:test");
const assert = require("assert");
const mem = {}; global.localStorage = { getItem: k => mem[k] || null, setItem: (k, v) => { mem[k] = String(v); } };
const W = require("./weekly-summary.js");

const add = (d, n) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
function docs(today) {
  const weights = {}, days = {}, workouts = {};
  for (let i = 0; i < 14; i++) { const d = add(today, -i); weights[d] = { date: d, kg: i < 7 ? 90 : 90.6 }; }
  for (let i = 0; i < 5; i++) days[add(today, -i)] = { food: [{ kcal: 1500, eaten: true }, { kcal: 500, eaten: true }, { kcal: 400, eaten: false }] };
  workouts[add(today, -1)] = { sets: { Bench: [{ w: 60, r: 8 }] } }; workouts[add(today, -3)] = { sets: { Squat: [{ w: 80, r: 5 }] } }; workouts[add(today, -4)] = { sets: {} };
  return { weights, days, workouts };
}

test("the line: change in the weekly average, workouts, days logged; never the weight itself", () => {
  const r = W.build(docs("2026-12-05"), "2026-12-05");
  assert.strictEqual(r.body, "Down 0.6 kg on last week's average · 2 workouts · food logged 5 of 7 days, about 2,000 kcal a day. Tap for the full report.");
  assert.doesNotMatch(r.body, /90/);
});
test("no data still gives a sensible line", () => {
  assert.strictEqual(W.build({}, "2026-12-05").body, "0 workouts · food logged 0 of 7 days. Tap for the full report.");
});
test("next fire is the chosen weekday and time, strictly in the future", () => {
  const s = { on: true, day: 6, time: "09:00" };
  assert.strictEqual(W.nextFire(s, new Date("2026-12-03T10:00:00+03:00")).toISOString(), new Date("2026-12-05T09:00:00+03:00").toISOString());
  assert.strictEqual(W.nextFire(s, new Date("2026-12-05T09:00:00+03:00")).toISOString(), new Date("2026-12-12T09:00:00+03:00").toISOString());
});
test("off by default: nothing is scheduled and no permission asked; on schedules one replaceable notification; off cancels it", async () => {
  const calls = []; let perm = "prompt";
  const ln = { checkPermissions: async () => ({ display: perm }), requestPermissions: async () => { calls.push("ask"); perm = "granted"; return { display: perm }; },
    createChannel: async c => calls.push("channel:" + c.id), schedule: async o => calls.push(o.notifications[0]), cancel: async o => calls.push("cancel:" + o.notifications[0].id) };
  W._setPlugin(ln); W._setCtx({ docs: () => docs("2026-12-05"), render() {} });
  assert.strictEqual(W.settings().on, false);
  assert.strictEqual(await W.sync(), false); assert.deepStrictEqual(calls, []);
  await W.handle({ dataset: { ws: "toggle" } });
  assert.strictEqual(W.settings().on, true); assert.strictEqual(calls[0], "ask"); assert.strictEqual(calls[1], "channel:weekly_summary_v1");
  const n = calls[2]; assert.strictEqual(n.id, 7201); assert.strictEqual(n.schedule.at.getDay(), 6); assert.match(n.body, /workout/);
  const before = calls.length; await W.sync(); assert.strictEqual(calls.length, before, "same text and time is not re-scheduled");
  await W.handle({ dataset: { ws: "time" }, value: "20:30" });
  assert.strictEqual(calls[calls.length - 1].schedule.at.getHours(), 20);
  await W.handle({ dataset: { ws: "toggle" } });
  assert.strictEqual(calls[calls.length - 1], "cancel:7201"); assert.strictEqual(W.settings().on, false);
  assert.match(W.html(), /Off\. Turn on/);
});
test("refused notification permission keeps it off", async () => {
  mem[W.KEY] = "";
  W._setPlugin({ checkPermissions: async () => ({ display: "denied" }), requestPermissions: async () => ({ display: "denied" }), schedule: async () => { throw new Error("no"); }, cancel: async () => {} });
  let said = ""; W._setCtx({ docs: () => ({}), toast: t => { said = t; }, render() {} });
  await W.handle({ dataset: { ws: "toggle" } });
  assert.strictEqual(W.settings().on, false); assert.match(said, /stays off/);
});
