// Run: node --test modules/weigh-in-remind/weigh-in-remind.test.js
const test = require("node:test");
const assert = require("assert");
const fs = require("fs");
const path = require("path");

function fresh(stored) {
  const store = Object.assign({}, stored || {});
  global.window = { localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } } };
  delete require.cache[require.resolve("./weigh-in-remind.js")];
  const W = require("./weigh-in-remind.js");
  return { W, store };
}

// A stand-in for the Kotlin plugin that records every call.
function fakePlugin({ granted = true, entries = [] } = {}) {
  const calls = [];
  const p = {
    calls, entries,
    configure: async o => { calls.push(["configure", o]); return { next: o.on ? 1 : 0, armed: !!o.on }; },
    requestNotify: async () => { calls.push(["requestNotify"]); return { granted }; },
    take: async () => { calls.push(["take"]); return { entries: p.entries }; },
    forget: async o => { calls.push(["forget", o]); },
    setLogged: async o => { calls.push(["setLogged", o]); },
    addListener: () => { calls.push(["addListener"]); }
  };
  return p;
}

function ctxFor(weights, extra) {
  const toasts = [], ops = [];
  return Object.assign({
    toasts, ops,
    weights: () => weights,
    put: (col, id, doc) => { ops.push(["put", col, id, doc]); weights[id] = doc; },
    remove: (col, id) => { ops.push(["remove", col, id]); delete weights[id]; },
    toast: m => toasts.push(m), render: () => { }, today: () => "2026-12-03", ready: () => true, defaultUnit: () => "kg"
  }, extra || {});
}

test("off by default for new users and for existing users who never touched it", () => {
  for (const stored of [undefined, { "aziz-cut": "{}" }]) {
    const { W } = fresh(stored);
    assert.strictEqual(W.settings().on, false);
    assert.deepStrictEqual(W.settings().days, [1, 4]);
    assert.strictEqual(W.settings().time, "08:30");
  }
});

test("left off: init and every render make no native call (no schedule, no permission prompt, no reminder)", async () => {
  const { W } = fresh();
  const p = fakePlugin(); W._setPlugin(p);
  const c = ctxFor({ "2026-12-03": { date: "2026-12-03", kg: 92 } });
  W.init(c); W.onRender(); W.onRender();
  await new Promise(r => setTimeout(r, 5));
  assert.deepStrictEqual(p.calls, []);
  assert.match(W.html(), /aria-checked="false"/);
  assert.match(W.html(), /Suggested: Monday and Thursday at 8:30 a\.m\./);
  assert.doesNotMatch(W.html(), /data-wir="day"/, "no day/time controls while off");
});

test("turning it on asks for notification permission first, then schedules Mon + Thu 8:30 in the chosen unit", async () => {
  const { W } = fresh();
  const p = fakePlugin(); W._setPlugin(p); W.init(ctxFor({}));
  await W.handle({ dataset: { wir: "toggle" } });
  assert.deepStrictEqual(p.calls.map(c => c[0]).slice(0, 2), ["requestNotify", "configure"]);
  assert.deepStrictEqual(p.calls[1][1], { on: true, days: [1, 4], hour: 8, minute: 30, unit: "kg" });
  assert.strictEqual(W.settings().on, true);
});

test("permission refused: stays off and nothing is scheduled", async () => {
  const { W } = fresh();
  const p = fakePlugin({ granted: false }); W._setPlugin(p); const c = ctxFor({}); W.init(c);
  await W.handle({ dataset: { wir: "toggle" } });
  assert.deepStrictEqual(p.calls.map(c => c[0]), ["requestNotify"]);
  assert.strictEqual(W.settings().on, false);
  assert.match(c.toasts[0], /notifications are allowed/);
});

test("turning it off cancels: configure({on:false}) and settings saved off", async () => {
  const { W } = fresh();
  const p = fakePlugin(); W._setPlugin(p); W.init(ctxFor({}));
  await W.handle({ dataset: { wir: "toggle" } });
  await W.handle({ dataset: { wir: "toggle" } });
  const last = p.calls.filter(c => c[0] === "configure").pop();
  assert.strictEqual(last[1].on, false);
  assert.strictEqual(W.settings().on, false);
});

test("days, every day, suggested schedule, time and unit", async () => {
  const { W } = fresh();
  const p = fakePlugin(); W._setPlugin(p); W.init(ctxFor({}));
  await W.handle({ dataset: { wir: "toggle" } });
  await W.handle({ dataset: { wir: "daily" } });
  assert.deepStrictEqual(W.settings().days, [0, 1, 2, 3, 4, 5, 6]);
  assert.match(W.summary(W.settings()), /^Every day at 8:30 a\.m\./);
  await W.handle({ dataset: { wir: "time" }, value: "19:05" });
  await W.handle({ dataset: { wir: "unit", k: "lb" } });
  assert.deepStrictEqual(p.calls.filter(c => c[0] === "configure").pop()[1], { on: true, days: [0, 1, 2, 3, 4, 5, 6], hour: 19, minute: 5, unit: "lb" });
  await W.handle({ dataset: { wir: "suggested" } });
  assert.deepStrictEqual([W.settings().days, W.settings().time], [[1, 4], "08:30"]);
  await W.handle({ dataset: { wir: "day", k: "1" } });
  await W.handle({ dataset: { wir: "day", k: "4" } });
  assert.deepStrictEqual(W.settings().days, [4], "the last day can't be removed");
  await W.handle({ dataset: { wir: "time" }, value: "25:00" });
  assert.strictEqual(W.settings().time, "08:30", "bad time ignored");
});

test("nextFire: Monday and Thursday at 8:30 local time", () => {
  const { W } = fresh();
  const s = { on: true, days: [1, 4], time: "08:30" };
  const wed = new Date(2026, 11, 2, 9, 0).getTime();          // Wed 2 Dec 2026
  assert.strictEqual(W.nextFire(s, wed), new Date(2026, 11, 3, 8, 30).getTime());
  const thuAt = new Date(2026, 11, 3, 8, 30).getTime();
  assert.strictEqual(W.nextFire(s, thuAt), new Date(2026, 11, 7, 8, 30).getTime(), "strictly after now");
  assert.strictEqual(W.nextFire({ on: false, days: [1], time: "08:30" }, wed), 0);
});

test("parseWeight: accepts 93.5, 93,5 and a typed unit; rejects anything else", () => {
  const { W } = fresh();
  assert.deepStrictEqual(W.parseWeight("93.5", "kg"), { ok: true, value: 93.5, unit: "kg", kg: 93.5 });
  assert.strictEqual(W.parseWeight(" 93,5 ", "kg").kg, 93.5);
  assert.strictEqual(W.parseWeight("206", "lb").kg, 93.4);
  assert.strictEqual(W.parseWeight("206 lbs", "kg").kg, 93.4, "unit typed with the number wins");
  assert.strictEqual(W.parseWeight("93.5kg", "lb").kg, 93.5);
  for (const bad of ["", "abc", "93.5.1", "9", "1000", "93.555", "-93", "93 5", "251"]) assert.strictEqual(W.parseWeight(bad, "kg").ok, false, bad);
  assert.strictEqual(W.parseWeight("60", "lb").ok, false, "60 lb is outside the lb range");
});

test("Kotlin and JS validate with the same pattern and ranges", () => {
  const kt = fs.readFileSync(path.join(__dirname, "android", "WeighIn.kt"), "utf8");
  assert.ok(kt.includes('Regex("^(\\\\d{1,3}(?:[.,]\\\\d{1,2})?)(kg|kgs|lb|lbs)?$")'));
  assert.ok(kt.includes("v in 66.0..551.0") && kt.includes("v in 30.0..250.0") && kt.includes("0.45359237"));
});

const E = (id, kg, at, extra) => Object.assign({ id, rid: id.split("-")[0], date: "2026-12-03", kg, value: kg, unit: "kg", at, undone: false }, extra || {});

test("direct reply entries land in the weight log once, even when replayed again", () => {
  const { W } = fresh();
  const weights = {}, state = {}, ops = [];
  const io = { put: (d, doc) => { ops.push(["put", d, doc.kg]); weights[d] = doc; }, remove: d => { ops.push(["remove", d]); delete weights[d]; } };
  const entries = [E("1-1", 93.5, 1000)];
  assert.deepStrictEqual(W.applyEntries(entries, weights, state, io).applied, ["1-1"]);
  assert.deepStrictEqual(weights["2026-12-03"], { date: "2026-12-03", kg: 93.5 });
  assert.strictEqual(W.applyEntries(entries, weights, state, io).changed, false);
  assert.strictEqual(ops.length, 1);
});

test("Undo after replay restores the earlier weigh-in, or removes the new one", () => {
  const { W } = fresh();
  const weights = { "2026-12-03": { date: "2026-12-03", kg: 92.8 } }, state = {};
  const io = { put: (d, doc) => { weights[d] = doc; }, remove: d => { delete weights[d]; } };
  W.applyEntries([E("1-1", 93.5, 1000)], weights, state, io);
  assert.strictEqual(weights["2026-12-03"].kg, 93.5);
  W.applyEntries([E("1-1", 93.5, 1000, { undone: true })], weights, state, io);
  assert.strictEqual(weights["2026-12-03"].kg, 92.8);

  const w2 = {}, s2 = {}, io2 = { put: (d, doc) => { w2[d] = doc; }, remove: d => { delete w2[d]; } };
  W.applyEntries([E("2-1", 93.5, 1000)], w2, s2, io2);
  W.applyEntries([E("2-1", 93.5, 1000, { undone: true })], w2, s2, io2);
  assert.deepStrictEqual(w2, {});
});

test("Undo never overwrites a weigh-in typed in the app afterwards", () => {
  const { W } = fresh();
  const weights = {}, state = {};
  const io = { put: (d, doc) => { weights[d] = doc; }, remove: d => { delete weights[d]; } };
  W.applyEntries([E("1-1", 93.5, 1000)], weights, state, io);
  weights["2026-12-03"] = { date: "2026-12-03", kg: 93.1 };  // corrected in the app
  W.applyEntries([E("1-1", 93.5, 1000, { undone: true })], weights, state, io);
  assert.strictEqual(weights["2026-12-03"].kg, 93.1);
});

test("Undo before the app opened: nothing reaches the log", () => {
  const { W } = fresh();
  const weights = {}, state = {};
  const r = W.applyEntries([E("1-1", 93.5, 1000, { undone: true })], weights, state, { put: () => assert.fail("put"), remove: () => assert.fail("remove") });
  assert.deepStrictEqual([r.applied, r.done, weights], [[], ["1-1"], {}]);
});

test("accidental duplicate (same number again within 2 minutes) is one entry", () => {
  const { W } = fresh();
  const weights = {}, state = {}; let puts = 0;
  const io = { put: (d, doc) => { puts++; weights[d] = doc; }, remove: () => { } };
  const r = W.applyEntries([E("1-1", 93.5, 1000), E("2-1", 93.5, 61000)], weights, state, io);
  assert.deepStrictEqual([r.applied, puts], [["1-1"], 1]);
});

test("the app replays the phone's queue on start, toasts, forgets settled entries and tells the phone today is logged", async () => {
  const { W, store } = fresh({ "mizan-weighin-remind": JSON.stringify({ on: true, days: [1, 4], time: "08:30" }) });
  const p = fakePlugin({ entries: [E("1-1", 93.5, Date.now())] }); W._setPlugin(p);
  const weights = {}, c = ctxFor(weights); W.init(c);
  await new Promise(r => setTimeout(r, 5));
  assert.deepStrictEqual(weights["2026-12-03"], { date: "2026-12-03", kg: 93.5 });
  assert.match(c.toasts[0], /from the notification added/);
  assert.ok(p.calls.some(x => x[0] === "configure" && x[1].on === true), "re-arms on start when on");
  assert.ok(p.calls.some(x => x[0] === "setLogged" && x[1].date === "2026-12-03"), "today's reminder is skipped");
  assert.ok(JSON.parse(store["mizan-weighin-applied"])["1-1"]);
  // Undo pressed on the notification later: the next sync takes it back out.
  p.entries = [E("1-1", 93.5, Date.now(), { undone: true })];
  await W.sync();
  assert.strictEqual(weights["2026-12-03"], undefined);
  assert.ok(p.calls.some(x => x[0] === "forget" && x[1].ids.includes("1-1")));
});

test("the queue waits until the weight log has loaded", async () => {
  const { W } = fresh({ "mizan-weighin-remind": JSON.stringify({ on: true }) });
  const p = fakePlugin({ entries: [E("1-1", 93.5, Date.now())] }); W._setPlugin(p);
  let ready = false; const weights = {}; const c = ctxFor(weights, { ready: () => ready }); W.init(c);
  await new Promise(r => setTimeout(r, 5));
  assert.deepStrictEqual(weights, {});
  ready = true; W.onRender();
  assert.strictEqual(weights["2026-12-03"].kg, 93.5);
});

// ---- the Android side ----
const ROOT = path.join(__dirname, "..", "..");
const kt = n => fs.readFileSync(path.join(__dirname, "android", n), "utf8");

test("Kotlin sources are copied into the Android project unchanged and registered", () => {
  for (const f of ["WeighIn.kt", "WeighInPlugin.kt", "WeighInReceiver.kt"]) {
    assert.strictEqual(fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/azizfitness/app", f), "utf8"), kt(f), "copy modules/weigh-in-remind/android/" + f);
  }
  assert.match(fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/azizfitness/app/MainActivity.java"), "utf8"), /registerPlugin\(WeighInPlugin\.class\)/);
  const man = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.match(man, /<receiver android:name="\.WeighInReceiver" android:exported="false" \/>/, "reply/undo receiver is private");
  assert.match(man, /WeighInBootReceiver[\s\S]*BOOT_COMPLETED[\s\S]*MY_PACKAGE_REPLACED/);
  assert.match(man, /RECEIVE_BOOT_COMPLETED/);
});

test("Kotlin: saved is confirmed only after a successful commit, the number never goes in a notification, a reminder takes one entry", () => {
  const w = kt("WeighIn.kt");
  const reply = w.slice(w.indexOf("fun reply("), w.indexOf("fun undo("));
  assert.ok(reply.indexOf("if (!writeEntries(ctx, a))") < reply.indexOf("postSaved(ctx, id)"), "commit before Weight saved");
  assert.match(w, /\.commit\(\)/);
  assert.match(reply, /optString\("rid"\) == rid && !e\.optBoolean\("undone"\)/, "second reply to the same reminder ignored");
  assert.match(reply, /if \(p == null\) \{ postAsk/, "invalid input asks again");
  for (const fn of ["fun postAsk(", "fun postSaved("]) {
    const body = w.slice(w.indexOf(fn), w.indexOf("\n    }\n", w.indexOf(fn)));
    assert.doesNotMatch(body, /\.kg|\.value|p\.kg|optDouble/, fn + " must not show the weight");
  }
  assert.match(w, /setContentTitle\("Log your weight\."\)/);
  assert.match(w, /"Log weight"/);
  assert.match(w, /setContentTitle\("Weight saved"\)/);
  assert.match(w, /"Undo"/);
  assert.match(w, /FLAG_MUTABLE/, "direct reply needs a mutable PendingIntent on Android 12+");
  // Off = nothing armed and nothing showing.
  const cancel = w.slice(w.indexOf("fun cancel("), w.indexOf("fun isArmed("));
  assert.match(cancel, /am\.cancel/); assert.match(cancel, /cancel\(NOTE_ID\)/);
  assert.match(w, /fun fire\(ctx: Context\) \{\s*val s = settings\(ctx\)\s*if \(!s\.on\) \{ cancel\(ctx\); return \}/);
  const p = kt("WeighInPlugin.kt");
  assert.match(p, /if \(on\) WeighIn\.schedule\(context\) else \{ WeighIn\.cancel\(context\); 0L \}/);
  assert.match(p, /requestPermissionForAlias\("notifications"/);
  assert.match(kt("WeighInReceiver.kt"), /if \(WeighIn\.settings\(ctx\)\.on\) WeighIn\.schedule\(ctx\)/, "reboot re-arms only when on");
});

test("tapping the reminder itself opens the weight box once; a reply or a plain open does not", async () => {
  const { W } = fresh({ "mizan-weighin-remind": JSON.stringify({ on: true }) });
  const p = fakePlugin(); let open = true; p.takeOpen = async () => { const o = open; open = false; return { open: o }; };
  W._setPlugin(p);
  let opened = 0; const c = ctxFor({}, { openWeight: () => { opened++; } }); W.init(c);
  await new Promise(r => setTimeout(r, 5));
  assert.strictEqual(opened, 1);
  await W.sync(); await W.sync();
  assert.strictEqual(opened, 1, "only once per tap");
});

test("Kotlin: the reminder's tap carries the open flag, Weight saved does not, and the text says how to reply in place", () => {
  const w = kt("WeighIn.kt"), p = kt("WeighInPlugin.kt");
  const ask = w.slice(w.indexOf("fun postAsk("), w.indexOf("fun postSaved(")), saved = w.slice(w.indexOf("fun postSaved("));
  assert.match(ask, /setContentIntent\(openPi\(ctx, true\)\)/);
  assert.match(saved, /setContentIntent\(openPi\(ctx, false\)\)/);
  assert.match(ask, /BigTextStyle/);
  assert.match(w, /Pull this down, tap Log weight and type it in/);
  assert.match(p, /override fun handleOnNewIntent/); assert.match(p, /WeighIn\.markOpen\(context, activity\?\.intent\)/);
  assert.match(w, /fun takeOpen[\s\S]*remove\("open"\)/, "the tap is consumed once");
});
