// node --test modules/health-activity/health-activity.test.js
process.env.TZ = "Asia/Kuwait";
const test = require("node:test");
const assert = require("assert");
const fs = require("fs"), path = require("path");
const H = require("./health-activity.js");
const Body = require("../health-connect-body/health-connect-body.js");

const at = (d, h, m = 0) => new Date(`${d}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+03:00`).getTime();
const SH = "com.sec.android.app.shealth", WATCH = "com.samsung.android.wear.shealth";
const NOW = at("2026-12-08", 12);
const ALL = { steps: true, distance: true, activeCalories: true, totalCalories: true, exercise: true, heartRate: true, restingHeartRate: true, sleep: true, weight: true, bodyFat: true, background: false, history: false };
const mem = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m }; };
const READ = () => ({ days: { "2026-12-07": { steps: 9120, distanceM: 6400, activeKcal: 510, totalKcal: 2710, exerciseMin: 62, hrAvg: 71, hrMin: 47, hrMax: 151, src: { steps: [SH, WATCH], total: [SH] } }, "2026-12-08": { steps: 3100, src: { steps: [SH] } } },
  sessions: [{ id: "a", startMs: at("2026-12-07", 18), endMs: at("2026-12-07", 19), type: 70, origin: WATCH }, { id: "b", startMs: at("2026-12-07", 18, 2), endMs: at("2026-12-07", 18, 58), type: 70, origin: SH }, { id: "c", startMs: at("2026-12-07", 7), endMs: at("2026-12-07", 7, 30), type: 79, origin: SH }],
  bodyFat: [{ timeMs: at("2026-12-07", 7), pct: 21.44, origin: SH }], weights: [{ timeMs: at("2026-12-07", 7), kg: 88.42, origin: SH }, { timeMs: at("2026-12-07", 21), kg: 89.5, origin: SH }],
  sleep: [{ startMs: at("2026-12-06", 23, 30), endMs: at("2026-12-07", 6, 30), asleepMs: 6.5 * 3600000, origin: SH }], granted: ALL, errors: [], zone: "Asia/Kuwait" });

function rig({ flag = true, enabled = true, granted = ALL, read = READ, uid = "u1", fail } = {}) {
  const storage = mem(); let clock = NOW; const calls = [], docs = {}; let meta = enabled ? { enabled: true } : {};
  const plugin = {
    status: async () => { calls.push("status"); return { available: "available", granted }; },
    requestAccess: async a => { calls.push("request:" + a.set); return { available: "available", granted: a.set === "extras" ? Object.assign({}, granted, { background: rig.bgAllowed !== false, history: true }) : granted }; },
    read: async a => { calls.push("read:" + Math.round((a.endMs - a.startMs) / 86400000)); if (fail) throw new Error(fail); return typeof read === "function" ? read(a) : read; },
    setBackground: async a => { calls.push("bg:" + a.enabled); plugin.bg = a; return { enabled: a.enabled }; },
  };
  const inst = H.create({ plugin, storage, now: () => clock, uid: () => uid, getMeta: () => meta, putMeta: async m => { meta = m; calls.push("meta"); },
    cloud: { set: async (d, doc) => { calls.push("set:" + d); docs[d] = Object.assign({}, docs[d], doc); }, removeAll: async () => { const n = Object.keys(docs).length; Object.keys(docs).forEach(k => delete docs[k]); return n; } },
    auth: async () => ({ refreshToken: "rt", apiKey: "k", projectId: "p", uid }), sleepByDay: Body.sleepByDay });
  if (flag) inst.setFlag(true);
  return { inst, calls, docs, plugin, storage, meta: () => meta, tick: ms => { clock += ms; } };
}

test("buildDocs: one doc per day, a metric with no reading is absent (never 0), sources kept", () => {
  const d = H.buildDocs(READ(), { sleepByDay: Body.sleepByDay });
  const a = d["2026-12-07"], b = d["2026-12-08"];
  assert.equal(a.steps, 9120); assert.equal(a.distanceM, 6400); assert.equal(a.totalKcal, 2710); assert.deepEqual(a.src.steps, [SH, WATCH]);
  assert.equal(a.bodyFatPct, 21.4); assert.equal(a.hcKg, 88.42, "the morning weight"); assert.equal(a.sleepH, 6.5); assert.deepEqual(a.src.sleep, [SH]);
  assert.equal(b.steps, 3100); assert.ok(!("totalKcal" in b) && !("distanceM" in b) && !("hrAvg" in b) && !("sleepH" in b));
  assert.deepEqual(H.buildDocs({ days: { "2026-12-01": { src: {} } } }), {}, "a day with nothing recorded makes no doc");
});

test("the same workout from watch and phone is kept once; separate sessions stay", () => {
  const s = H.dedupeSessions(READ().sessions);
  assert.equal(s.length, 2); assert.deepEqual(s.map(x => x.id), ["c", "a"]);
  const d = H.buildDocs(READ())["2026-12-07"];
  assert.deepEqual(d.sessions.map(x => [x.type, x.min, x.o]), [["walking", 30, SH], ["strength training", 60, WATCH]]);
  assert.equal(d.exerciseMin, 62, "Health Connect's own merged total wins over our sum");
  const noAgg = READ(); delete noAgg.days["2026-12-07"].exerciseMin; assert.equal(H.buildDocs(noAgg)["2026-12-07"].exerciseMin, 90);
});

test("account 1 (not offered the feature): no card, nothing read, asked or written", async () => {
  const r = rig({ flag: false, enabled: false });
  assert.equal(r.inst.html(), ""); assert.equal(r.inst.offered(), false);
  assert.deepEqual(await r.inst.autoSync(), { skipped: "off" }); assert.deepEqual(await r.inst.sync(), { skipped: "off" });
  assert.ok((await r.inst.enable()).error); assert.deepEqual(await r.inst.setBackground(true), { skipped: "off" });
  assert.deepEqual(r.calls, []); assert.deepEqual(r.docs, {});
  const stale = rig({ flag: false, enabled: true });   // a leftover "enabled" without the flag changes nothing either
  assert.deepEqual(await stale.inst.autoSync(), { skipped: "off" }); assert.deepEqual(stale.calls, []);
});

test("account 2 (offered, not switched on): the card explains and offers Switch on; nothing is read", async () => {
  const r = rig({ enabled: false });
  assert.match(r.inst.html(), /data-act="hacton"/); assert.match(r.inst.html(), /Off until you switch it on/);
  assert.deepEqual(await r.inst.autoSync(), { skipped: "off" }); assert.deepEqual(r.calls, []);
});

test("account 3 (switched on): consent is saved first, then the phone's sheet, then 90 days are written once", async () => {
  const r = rig({ enabled: false });
  const res = await r.inst.enable();
  assert.deepEqual(r.calls.slice(0, 4), ["status", "meta", "request:data", "meta"]);
  assert.ok(r.calls.includes("read:90")); assert.equal(res.written, 2);
  assert.equal(r.meta().enabled, true); assert.ok(r.meta().consentAt); assert.equal(r.meta().lastSyncAt, NOW); assert.equal(r.meta().from, "2026-12-07"); assert.equal(r.meta().granted.steps, true);
  assert.equal(r.docs["2026-12-07"].via, "app"); assert.equal(r.docs["2026-12-07"].at, NOW); assert.equal(r.docs["2026-12-07"].steps, 9120);
  assert.match(r.inst.html(), /Last synced today 12:00 · last 2 days\./); assert.doesNotMatch(r.inst.html(), /from 2026-/); assert.match(r.inst.html(), /Resting heart rate<\/span><span class="muted">nothing in Health Connect/);
  // again: throttled, then a 3-day re-read that writes nothing when nothing changed
  const n = r.calls.length; assert.deepEqual(await r.inst.autoSync(), { skipped: "recent" }); assert.equal(r.calls.length, n);
  r.tick(16 * 60000); const again = await r.inst.autoSync();
  assert.equal(again.written, 0); assert.ok(r.calls.includes("read:3")); assert.equal(r.calls.filter(c => c.startsWith("set:")).length, 2);
});

test("denied permissions and failures are reported, not thrown; older history falls back to 30 days", async () => {
  const none = rig({ granted: {} }); const a = await none.inst.sync();
  assert.match(a.error, /Nothing is allowed/); assert.ok(!none.calls.some(c => c.startsWith("read")));
  const partial = rig({ granted: { steps: true, sleep: false }, read: { days: { "2026-12-08": { steps: 3100 } }, granted: { steps: true }, errors: [] } });
  assert.equal((await partial.inst.sync()).written, 1); assert.match(partial.inst.html(), /Sleep<\/span><span class="muted">not allowed/);
  const boom = rig({ fail: "java.lang.SecurityException: permission denied" }); const b = await boom.inst.sync();
  assert.match(b.error, /denied/); assert.match(boom.meta().lastError, /denied/); assert.deepEqual(boom.docs, {});
  const old = rig({ read: a2 => (a2.endMs - a2.startMs > 31 * 86400000 ? Object.assign(READ(), { errors: ["steps: history"] }) : READ()) });
  await old.inst.sync(); assert.deepEqual(old.calls.filter(c => c.startsWith("read")), ["read:90", "read:30"]); assert.equal(old.meta().lastError, "");
});

test("background sync is its own yes; off, delete and an account switch all stop it", async () => {
  const r = rig(); await r.inst.sync();
  const on = await r.inst.setBackground(true);
  assert.equal(on.background, true); assert.ok(r.calls.includes("request:extras")); assert.deepEqual(r.plugin.bg, { enabled: true, refreshToken: "rt", apiKey: "k", projectId: "p", uid: "u1", source: "" }); assert.equal(r.meta().background, true);
  await r.inst.disable(); assert.equal(r.plugin.bg.enabled, false); assert.equal(r.meta().enabled, false); assert.deepEqual(await r.inst.autoSync(), { skipped: "off" });
  rig.bgAllowed = false; const no = rig(); const res = await no.inst.setBackground(true); rig.bgAllowed = true;
  assert.equal(res.background, false); assert.match(res.error, /not allowed/); assert.ok(!no.calls.includes("bg:true"));
  const d = rig(); await d.inst.sync(); assert.equal(Object.keys(d.docs).length, 2);
  assert.deepEqual(await d.inst.deleteData(), { removed: 2 }); assert.deepEqual(d.docs, {}); assert.equal(d.meta().enabled, false); assert.ok(d.calls.includes("bg:false"));
  const off = rig(); await off.inst.setBackground(true); off.inst.setFlag(false);   // rollback from the service
  assert.equal(off.plugin.bg.enabled, false); assert.equal(off.inst.html(), ""); assert.deepEqual(await off.inst.autoSync(), { skipped: "off" });
});

test("native: the compiled copies match, the plugin is registered, permissions are declared and the saved sign-in is left out of backups", () => {
  const root = path.join(__dirname, "../.."), java = path.join(root, "android/app/src/main/java/com/azizfitness/app");
  for (const f of ["HealthActivityPlugin.kt", "ActivitySyncWorker.kt"]) assert.equal(fs.readFileSync(path.join(java, f), "utf8"), fs.readFileSync(path.join(__dirname, "android", f), "utf8"), "copy modules/health-activity/android/" + f + " into " + java);
  assert.match(fs.readFileSync(path.join(java, "MainActivity.java"), "utf8"), /registerPlugin\(HealthActivityPlugin\.class\)/);
  const manifest = fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
  for (const p of ["READ_DISTANCE", "READ_ACTIVE_CALORIES_BURNED", "READ_TOTAL_CALORIES_BURNED", "READ_EXERCISE", "READ_HEART_RATE", "READ_RESTING_HEART_RATE", "READ_BODY_FAT", "READ_HEALTH_DATA_IN_BACKGROUND", "READ_HEALTH_DATA_HISTORY"]) assert.ok(manifest.includes("android.permission.health." + p + '"'), p);
  assert.ok(!/health\.WRITE_/.test(manifest), "read only");
  for (const f of ["backup_rules.xml", "data_extraction_rules.xml"]) assert.match(fs.readFileSync(path.join(root, "android/app/src/main/res/xml", f), "utf8"), /mizan_activity_sync\.xml/);
  assert.match(fs.readFileSync(path.join(root, "android/app/build.gradle"), "utf8"), /androidx\.work:work-runtime-ktx/);
});

// Aziz's 7 Dec 2026: Health Connect's mix took distance and active calories from the phone and the total from Fitbit.
const FITBIT = "com.fitbit.FitbitMobile", PHONE = "android";
const MIXED = main => () => ({ mainSource: main, days: { "2026-12-07": Object.assign({ src: { steps: [SH], distance: [PHONE], active: [PHONE], total: [FITBIT] },
    by: { steps: { [SH]: 2793, [PHONE]: 2650 }, distanceM: { [SH]: 2240, [PHONE]: 1790 }, activeKcal: { [SH]: 153, [PHONE]: 230 }, totalKcal: { [SH]: 2083, [FITBIT]: 1850 } } },
    main === SH ? { steps: 2793, distanceM: 2240, activeKcal: 153, totalKcal: 2083, main: SH } : main === FITBIT ? { steps: null, distanceM: null, activeKcal: null, totalKcal: 1850, main: FITBIT } : { steps: 2793, distanceM: 1790, activeKcal: 230, totalKcal: 1850 }) },
  sessions: [], bodyFat: [], weights: [], sleep: [], granted: ALL, errors: [], zone: "Asia/Kuwait" });

test("one main app: the day's numbers all come from Samsung Health, the other apps' values are kept aside", async () => {
  const d = H.buildDocs(MIXED(SH)())["2026-12-07"];
  assert.deepEqual([d.steps, d.distanceM, d.activeKcal, d.totalKcal, d.main], [2793, 2240, 153, 2083, SH]);
  assert.equal(d.by.totalKcal[FITBIT], 1850); assert.equal(d.by.distanceM[PHONE], 1790);
  const r = rig({ read: a => { r.source = a.source; return MIXED(SH)(); } }); const out = await r.inst.sync();
  assert.equal(out.written, 1); assert.equal(r.source, ""); assert.equal(r.meta().mainSource, SH); assert.equal(r.inst.sourceChoice(), "auto");
  const html = r.inst.html(); assert.match(html, /Numbers come from:<\/b> Samsung Health/); assert.match(html, /data-act="hactsrc" data-v="com.fitbit.FitbitMobile"/); assert.match(html, />Fitbit</); assert.match(html, />This phone</);
  await r.inst.sync(); assert.equal(r.source, SH, "the resolved app is passed on later reads so a short window cannot flip it");
});

test("a metric the main app does not share is null (clearing an older mixed value), never borrowed; choosing an app re-reads the history", async () => {
  const d = H.buildDocs(MIXED(FITBIT)())["2026-12-07"];
  assert.equal(d.steps, null); assert.equal(d.distanceM, null); assert.equal(d.activeKcal, null); assert.equal(d.totalKcal, 1850);
  let main = SH; const r = rig({ read: a => { r.source = a.source; return MIXED(a.source === FITBIT ? FITBIT : a.source === "merged" ? "" : main)(); } });
  await r.inst.sync(); r.calls.length = 0;
  const res = await r.inst.setSource(FITBIT);
  assert.equal(r.meta().source, FITBIT); assert.equal(r.source, FITBIT); assert.ok(r.calls.includes("read:90")); assert.equal(res.written, 1);
  assert.equal(r.docs["2026-12-07"].steps, null); assert.equal(r.docs["2026-12-07"].totalKcal, 1850);
  assert.match(r.inst.html(), /Fitbit does not share steps, distance, active calories with Health Connect/);
  await r.inst.setSource("merged"); assert.equal(r.source, "merged"); assert.equal(r.docs["2026-12-07"].totalKcal, 1850); assert.equal(r.docs["2026-12-07"].distanceM, 1790);
  assert.match(r.inst.html(), /Health Connect's own mix/);
  await r.inst.setBackground(true); assert.equal(r.plugin.bg.source, "merged");
});

test("the first sync after this update rewrites the history once in the new format", async () => {
  const r = rig({ read: MIXED(SH) }); await r.inst.sync(); r.calls.length = 0; r.tick(3600000);
  await r.inst.sync(); assert.ok(r.calls.includes("read:3"));
  const s = JSON.parse(r.storage.getItem(H.KEY)); delete s.fmt; r.storage.setItem(H.KEY, JSON.stringify(s)); r.calls.length = 0; r.tick(3600000);
  await r.inst.sync(); assert.ok(r.calls.includes("read:90"));
});
