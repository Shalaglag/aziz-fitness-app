// node --test modules/phone-sleep/phone-sleep.test.js
process.env.TZ = "Asia/Kuwait";
const test = require("node:test");
const assert = require("assert");
const fs = require("fs"), path = require("path");
const P = require("./phone-sleep.js");
const ROOT = path.join(__dirname, "../..");

const T = (d, hm) => new Date(`${d}T${hm}:00+03:00`).getTime();
// use(d, "23:40", 30) = unlocked at 23:40 for 30 minutes
const use = (d, hm, min) => [{ t: T(d, hm), k: "on" }, { t: T(d, hm), k: "unlock" }, { t: T(d, hm) + min * 60000, k: "off" }, { t: T(d, hm) + min * 60000 + 500, k: "lock" }];
const D0 = "2026-12-07", D1 = "2026-12-08";

test("a plain night: last use at night to first pickup in the morning", () => {
  const ev = [...use(D0, "21:00", 20), ...use(D0, "23:40", 30), ...use(D1, "06:30", 15)];
  const e = P.estimate(ev, D1, T(D1, "07:00"));
  assert.strictEqual(e.hours, 6.33);                      // 00:10 → 06:30 = 6 h 20 m
  assert.deepStrictEqual([e.startMs, e.endMs, e.awakeMs], [T(D1, "00:10"), T(D1, "06:30"), 0]);
});
test("waking up and using the phone for 20 minutes joins the halves and takes the 20 minutes off", () => {
  const ev = [...use(D0, "23:40", 30), ...use(D1, "03:00", 20), ...use(D1, "07:00", 10)];
  const e = P.estimate(ev, D1, T(D1, "07:30"));
  assert.deepStrictEqual([e.startMs, e.endMs], [T(D1, "00:10"), T(D1, "07:00")]);
  assert.strictEqual(e.awakeMs, 20 * 60000);
  assert.strictEqual(e.hours, 6.5);                       // 6 h 50 in bed − 20 min
});
test("several screen on/offs in one wake-up are one wake-up", () => {
  const ev = [...use(D0, "23:00", 30), ...use(D1, "03:00", 4), ...use(D1, "03:07", 6), ...use(D1, "03:15", 5), ...use(D1, "07:00", 10)];
  const e = P.estimate(ev, D1, T(D1, "07:30"));
  assert.strictEqual(e.awakeMs, 20 * 60000); assert.strictEqual(e.hours, 7.17);   // 23:30→07:00 = 7.5 h − 20 min
});
test("a quiet evening and then the phone before bed is going to bed, not a wake-up", () => {
  const ev = [...use(D0, "21:00", 20), ...use(D0, "23:40", 30), ...use(D1, "06:30", 15)];
  assert.strictEqual(P.estimate(ev, D1, T(D1, "07:00")).startMs, T(D1, "00:10"));
});
test("a long time on the phone at night ends the night there; a morning hour without the phone is not sleep unless it is long", () => {
  const long = [...use(D0, "22:00", 30), ...use(D1, "02:30", 90), ...use(D1, "08:00", 10)];
  assert.strictEqual(P.estimate(long, D1, T(D1, "08:30")).hours, 4);               // only 04:00 → 08:00
  const shower = [...use(D0, "23:30", 30), ...use(D1, "06:30", 10), ...use(D1, "07:10", 20)];
  assert.strictEqual(P.estimate(shower, D1, T(D1, "08:00")).hours, 6.5);           // the 30 min after 06:40 is not added
});
test("the screen lighting up for a notification is not use; a phone with no lock falls back to screen on/off", () => {
  const ev = [...use(D0, "23:30", 30), { t: T(D1, "03:00"), k: "on" }, { t: T(D1, "03:00") + 8000, k: "off" }, ...use(D1, "06:00", 5)];
  assert.strictEqual(P.estimate(ev, D1, T(D1, "06:30")).hours, 6);
  const nolock = [{ t: T(D0, "23:00"), k: "on" }, { t: T(D0, "23:30"), k: "off" }, { t: T(D1, "06:30"), k: "on" }];
  assert.strictEqual(P.estimate(nolock, D1, T(D1, "06:31")).hours, 7);
});
test("no guess without a real night: an afternoon nap, under 3 hours, or no use before it", () => {
  assert.strictEqual(P.estimate([...use(D1, "13:00", 10), ...use(D1, "17:30", 10)], D1, T(D1, "18:00")), null);
  assert.strictEqual(P.estimate([...use(D1, "00:30", 10), ...use(D1, "03:10", 10)], D1, T(D1, "03:30")), null);
  assert.strictEqual(P.estimate(use(D1, "06:30", 10), D1, T(D1, "07:00")), null);
  assert.strictEqual(P.estimate([], D1, T(D1, "07:00")), null);
});
test("typed hours and a Health Connect night win; a cleared night stays cleared; the estimate refreshes itself", () => {
  const est = { hours: 6.5, startMs: 1, endMs: 2, awakeMs: 20 * 60000 }, now = new Date(T(D1, "08:00"));
  const typed = { sleep: 7 }, hc = { sleep: 6.3, sleepSrc: { source: "health-connect" } }, cleared = { sleepSrc: { source: "manual", cleared: true } };
  for (const d of [typed, hc, cleared]) assert.strictEqual(P.applySleep(d, est, now), d);
  const a = P.applySleep({ date: D1 }, est, now);
  assert.deepStrictEqual([a.sleep, a.sleepSrc.source, a.sleepSrc.awakeMin], [6.5, "phone-estimate", 20]);
  assert.strictEqual(P.applySleep(a, est, now), a);
  assert.strictEqual(P.applySleep(a, Object.assign({}, est, { hours: 6.8 }), now).sleep, 6.8);
});

function world(events, o = {}) {
  const days = {}, mem = {}; let granted = !!o.granted; const calls = [];
  const plugin = { hasAccess: async () => ({ granted }), openAccess: async () => { calls.push("open"); if (o.grantOnOpen) granted = true; }, screenEvents: async r => { calls.push("read"); if (!granted) throw new Error("usage access not granted"); return { events }; } };
  return { days, calls, plugin, storage: { getItem: k => mem[k] || null, setItem: (k, v) => { mem[k] = v; } }, getDay: d => days[d] || { date: d }, put: (c, id, doc) => { days[id] = doc; }, now: () => new Date(T(D1, "07:30")) };
}
test("off by default: nothing is read; on opens the system page once and then fills the box", async () => {
  const ev = [...use(D0, "23:40", 30), ...use(D1, "06:30", 15)];
  const w = world(ev, { grantOnOpen: true }), s = P.create(w);
  assert.strictEqual((await s.autoSync()).error, "off"); assert.deepStrictEqual(w.calls, []);
  assert.match(s.note({ date: D1 }), /data-act="pson"/);
  assert.deepStrictEqual(await s.turnOn(), { on: true, granted: false }); assert.deepStrictEqual(w.calls, ["open"]);
  const r = await s.syncNow();
  assert.strictEqual(r.today, 6.33); assert.strictEqual(w.days[D1].sleep, 6.33);
  assert.match(s.note(w.days[D1]), /Estimated from phone use: 12:10 AM to 6:30 AM\./);
  s.turnOff(); assert.strictEqual((await s.syncNow()).error, "off");
});
test("on without access says so; no plugin shows nothing", async () => {
  const w = world([]), s = P.create(w);
  await s.turnOn(); assert.strictEqual((await s.syncNow()).error, "needs-access");
  assert.match(s.note({ date: D1 }), /not allowed yet[\s\S]*psaccess/);
  const none = P.create({ plugin: null, storage: w.storage });
  assert.strictEqual(none.note({}), ""); assert.strictEqual(none.guideHTML(), "");
});
test("native pieces: the copy matches, the plugin is registered, the permission is declared", () => {
  const java = path.join(ROOT, "android/app/src/main/java/com/azizfitness/app");
  assert.strictEqual(fs.readFileSync(path.join(java, "PhoneSleepPlugin.kt"), "utf8"), fs.readFileSync(path.join(__dirname, "android/PhoneSleepPlugin.kt"), "utf8"));
  assert.match(fs.readFileSync(path.join(java, "MainActivity.java"), "utf8"), /registerPlugin\(PhoneSleepPlugin\.class\)/);
  assert.match(fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8"), /android\.permission\.PACKAGE_USAGE_STATS/);
});
