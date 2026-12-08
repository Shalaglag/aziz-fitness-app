// node --test modules/health-connect-body/health-connect-body.test.js
process.env.TZ = "Asia/Kuwait";
const test = require("node:test");
const assert = require("assert");
const fs = require("fs"), path = require("path");
const B = require("./health-connect-body.js");

const at = (d, h, m = 0) => new Date(`${d}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+03:00`).getTime();
const SH = "com.sec.android.app.shealth", WATCH = "com.samsung.android.wear.shealth";

test("a night counts for the day you woke up, awake time is left out", () => {
  const r = B.sleepByDay([{ startMs: at("2026-12-05", 23, 30), endMs: at("2026-12-06", 7, 0), asleepMs: 6.9 * 3600000, origin: SH }]);
  assert.deepStrictEqual(r, { "2026-12-06": { hours: 6.9, origin: SH } });
});
test("split night and nap from one app are added; two apps on the same night are not", () => {
  const r = B.sleepByDay([
    { startMs: at("2026-12-06", 0), endMs: at("2026-12-06", 4), origin: SH },
    { startMs: at("2026-12-06", 4, 30), endMs: at("2026-12-06", 7, 30), origin: SH },
    { startMs: at("2026-12-06", 0), endMs: at("2026-12-06", 7), origin: WATCH },
    { startMs: at("2026-12-06", 14), endMs: at("2026-12-06", 14, 5), origin: SH }   // 5-minute glitch
  ]);
  assert.deepStrictEqual(r["2026-12-06"], { hours: 7, origin: SH });
});
test("typed sleep is kept; synced sleep is refreshed; a cleared box stays cleared", () => {
  const row = { hours: 7.2, origin: SH }, now = new Date(at("2026-12-06", 8));
  const typed = { date: "d", sleep: 6 };
  assert.strictEqual(B.applySleep(typed, row, now), typed);
  const cleared = { date: "d", sleepSrc: { source: "manual", cleared: true } };
  assert.strictEqual(B.applySleep(cleared, row, now), cleared, "a synced night the person cleared stays cleared");
  assert.strictEqual(B.applySleep({ date: "d", sleepSrc: { source: "manual" } }, row, now).sleep, 7.2, "typed then emptied: filled again");
  const fresh = B.applySleep({ date: "d" }, row, now);
  assert.strictEqual(fresh.sleep, 7.2); assert.strictEqual(fresh.sleepSrc.source, "health-connect");
  assert.strictEqual(B.applySleep(fresh, row, now), fresh, "no rewrite when unchanged");
  assert.strictEqual(B.applySleep({ date: "d", sleep: 6.1, sleepSrc: { source: "phone-estimate" } }, row, now).sleepSrc.source, "health-connect", "a recorded night replaces a phone-use estimate");
  assert.strictEqual(B.applySleep(fresh, { hours: 7.5, origin: SH }, now).sleep, 7.5);
});
test("weight: first reading of the day, rounded, silly values dropped", () => {
  const r = B.weightByDay([
    { timeMs: at("2026-12-06", 19), kg: 91.2, origin: SH },
    { timeMs: at("2026-12-06", 6, 40), kg: 90.44, origin: SH },
    { timeMs: at("2026-12-05", 7), kg: 9, origin: SH }
  ]);
  assert.deepStrictEqual(r, { "2026-12-06": { kg: 90.4, origin: SH } });
});
test("weight: a typed weigh-in and a removed one are left alone", () => {
  const row = { kg: 90.4, origin: SH };
  assert.strictEqual(B.applyWeight({ date: "2026-12-06", kg: 90.1 }, "2026-12-06", row, {}), null);
  assert.strictEqual(B.applyWeight(undefined, "2026-12-06", row, { "2026-12-06": 1 }), null);
  const doc = B.applyWeight(undefined, "2026-12-06", row, {});
  assert.deepStrictEqual({ date: doc.date, kg: doc.kg, source: doc.source }, { date: "2026-12-06", kg: 90.4, source: "health-connect" });
  assert.strictEqual(B.applyWeight(doc, "2026-12-06", row, {}), null, "unchanged");
  assert.strictEqual(B.applyWeight(doc, "2026-12-06", { kg: 90.6, origin: SH }, {}).kg, 90.6);
});

function fakePlugin(o = {}) {
  const g = { sleep: !!o.sleep, weight: !!o.weight };
  return { g, asked: 0,
    isAvailable: async () => ({ status: o.status || "available" }),
    hasBodyAccess: async () => ({ sleep: g.sleep, weight: g.weight, granted: g.sleep && g.weight }),
    requestBodyAccess: async function () { this.asked++; Object.assign(g, o.grant || {}); return { granted: g.sleep && g.weight }; },
    readSleep: async () => ({ sessions: o.sessions || [] }), readWeight: async () => ({ records: o.records || [] }), openSettings: async () => {} };
}
function world() { const days = {}, weights = {}, mem = {}; return { days, weights,
  storage: { getItem: k => mem[k] || null, setItem: (k, v) => { mem[k] = v; } },
  getDay: d => days[d] || { date: d }, getWeight: d => weights[d],
  put: (c, id, doc) => { (c === "days" ? days : weights)[id] = doc; } }; }
const NOW = () => new Date(at("2026-12-06", 8));

test("sync fills today's sleep and weight, never prompts on auto, and is a no-op without the plugin", async () => {
  const w = world();
  assert.strictEqual((await B.create(Object.assign({ plugin: null }, w)).autoSync()).error, "no-plugin");
  const none = fakePlugin();
  const a = B.create(Object.assign({ plugin: none, now: NOW }, w));
  assert.strictEqual((await a.autoSync()).error, "needs-permission"); assert.strictEqual(none.asked, 0);
  const p = fakePlugin({ sleep: true, weight: true,
    sessions: [{ startMs: at("2026-12-05", 23), endMs: at("2026-12-06", 6, 30), origin: SH }],
    records: [{ timeMs: at("2026-12-06", 6, 45), kg: 90.3, origin: SH }, { timeMs: at("2026-12-04", 7), kg: 90.9, origin: SH }] });
  w.weights["2026-12-04"] = { date: "2026-12-04", kg: 91 };
  const b = B.create(Object.assign({ plugin: p, now: NOW }, w));
  const r = await b.syncNow();
  assert.deepStrictEqual([r.sleepToday, r.weightToday, r.sleepDays, r.weightDays], [7.5, 90.3, 1, 1]);
  assert.strictEqual(w.weights["2026-12-04"].kg, 91, "typed weigh-in kept");
  assert.match(b.sleepNote(w.days["2026-12-06"]), /From Samsung Health/);
  b.dismissWeight("2026-12-06"); delete w.weights["2026-12-06"];
  assert.strictEqual((await b.syncNow()).weightDays, 0, "a removed synced weigh-in stays removed");
});
test("only one of the two allowed still works; manual sync asks once", async () => {
  const w = world();
  const p = fakePlugin({ grant: { sleep: true }, sessions: [{ startMs: at("2026-12-05", 23), endMs: at("2026-12-06", 6), origin: SH }], records: [{ timeMs: at("2026-12-06", 7), kg: 90, origin: SH }] });
  const b = B.create(Object.assign({ plugin: p, now: NOW }, w));
  const r = await b.syncNow();
  assert.strictEqual(p.asked, 1); assert.strictEqual(r.sleepToday, 7); assert.strictEqual(r.weightToday, null);
  assert.deepStrictEqual(w.weights, {});
  assert.match(b.guideHTML(), /On for sleep\./);
  assert.match(b.sleepNote({ date: "2026-12-07" }), /newest sleep Health Connect has is Dec 5, 11:00 PM to Dec 6, 6:00 AM from Samsung Health \(1 in 14 days\)[\s\S]*hcbodysync/, "allowed, other nights only: says what it has");
  assert.strictEqual(b.sleepNote({ date: "2026-12-07", sleep: 7 }), "", "typed hours: no note");
});
test("the compiled plugin copy matches its source and the manifest asks for both read permissions", () => {
  const root = path.join(__dirname, "../..");
  const src = fs.readFileSync(path.join(root, "modules/health-connect/android/HealthConnectPlugin.kt"), "utf8");
  assert.strictEqual(fs.readFileSync(path.join(root, "android/app/src/main/java/com/azizfitness/app/HealthConnectPlugin.kt"), "utf8"), src);
  for (const m of ["hasBodyAccess", "requestBodyAccess", "readSleep", "readWeight"]) assert.match(src, new RegExp("fun " + m + "\\("));
  const manifest = fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.match(manifest, /health\.READ_SLEEP/); assert.match(manifest, /health\.READ_WEIGHT/);
});
test("allowed but Health Connect returns nothing: the box says so instead of staying silent", async () => {
  const w = world();
  const b = B.create(Object.assign({ plugin: fakePlugin({ sleep: true }), now: NOW }, w));
  const r = await b.syncNow();
  assert.strictEqual(r.sleepSeen, 0);
  assert.match(b.sleepNote({ date: "2026-12-06" }), /gave Mizan no sleep at all for the last 14 days/);
  assert.match(b.guideHTML(), /Sleep records read: 0\./);
});
