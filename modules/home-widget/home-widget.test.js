// node --test modules/home-widget/home-widget.test.js
const test = require("node:test");
const assert = require("assert");
const fs = require("fs"), path = require("path");
const H = require("./home-widget.js");
const ROOT = path.join(__dirname, "../..");
const day = { date: "2026-12-06", kcalEaten: 870.4, kcalTarget: 2000, protein: 74.6, proteinGoal: 160, waterMl: 1500, waterGoalMl: 3500 };

test("numbers are whole and clamped", () => {
  const n = H.numbers(Object.assign({}, day, { carbs: 128.4, carbsGoal: 220, fat: 41, fatGoal: 70, dayLabel: "Push A day", training: 1, wkToday: "Push A", wkExercises: 6, lastName: "Lower B", lastDate: "2026-12-05", lastMin: 42, lastSets: 18, week: "1101012" }));
  assert.deepStrictEqual(n, { date: "2026-12-06", kcalEaten: 870, kcalTarget: 2000, protein: 75, proteinGoal: 160, carbs: 128, carbsGoal: 220, fat: 41, fatGoal: 70,
    waterMl: 1500, waterGoalMl: 3500, dayLabel: "Push A day", training: true, wkToday: "Push A", wkExercises: 6, wkDoneToday: false,
    lastName: "Lower B", lastDate: "2026-12-05", lastMin: 42, lastSets: 18, week: "1101012" });
  const bad = H.numbers({ date: "x", kcalEaten: -5, waterMl: 1e9, dayLabel: "a\nb".repeat(20), week: "12x" });
  assert.strictEqual(bad.date, ""); assert.strictEqual(bad.kcalEaten, 0); assert.strictEqual(bad.waterMl, 20000);
  assert.ok(bad.dayLabel.length <= 28 && !/\n/.test(bad.dayLabel), "labels are one short line"); assert.strictEqual(bad.week, "0000000");
});
test("workoutInfo: last finished workout and the last 7 days", () => {
  const at = (d, h) => new Date(d + "T" + h + ":00").getTime();
  const w = {
    a: { name: "Push B", start: at("2026-12-07", "15:30"), end: at("2026-12-07", "16:20"), exercises: [] },
    b: { name: "Lower B", start: at("2026-12-12", "10:00"), end: at("2026-12-12", "10:42"), exercises: [{ sets: [{ done: true }, { done: true, t: "w" }, { done: false }, { done: true }] }] },
    c: { name: "Live", start: at("2026-12-10", "09:00") } };
  assert.deepStrictEqual(H.workoutInfo(w, "2026-12-13", true), { week: "1001012", wkDoneToday: false, lastName: "Lower B", lastDate: "2026-12-12", lastMin: 42, lastSets: 2 });
  assert.deepStrictEqual(H.workoutInfo({}, "2026-12-13", false), { week: "0000000", wkDoneToday: false, lastName: "", lastDate: "", lastMin: 0, lastSets: 0 });
  assert.strictEqual(H.workoutInfo(w, "2026-12-12", true).week.slice(-1), "1", "trained today shows done, not planned");
});
test("no plugin: nothing happens and Settings shows nothing", async () => {
  H._setPlugin(null);
  assert.strictEqual(await H.push(day), false); assert.strictEqual(H.html(), "");
});
test("sends only when the numbers change; the card offers Add until a widget exists", async () => {
  const sent = []; let widgets = 0;
  H._setPlugin({ update: async n => { sent.push(n); return { count: widgets }; }, status: async () => ({ count: widgets, canPin: true }), requestPin: async () => { widgets = 1; return { asked: true }; } });
  assert.strictEqual(await H.push(day), true); assert.strictEqual(await H.push(day), false);
  assert.strictEqual(await H.push(Object.assign({}, day, { waterMl: 1750 })), true);
  assert.strictEqual(sent.length, 2); assert.strictEqual(sent[1].waterMl, 1750);
  assert.strictEqual(await H.push({ date: "2026-12-06" }), false, "no target yet: nothing to draw");
  await H.refreshStatus(); assert.match(H.html(), /data-hw="pin"/);
  await H.handle({ dataset: { hw: "pin" } }); await H.refreshStatus();
  assert.doesNotMatch(H.html(), /data-hw="pin"/); assert.match(H.html(), /On your home screen/);
});
test("native pieces are in place: copies match, plugin registered, four receivers, layouts and drawables declared", () => {
  const java = path.join(ROOT, "android/app/src/main/java/com/azizfitness/app"), res = path.join(ROOT, "android/app/src/main/res");
  for (const f of ["HomeWidget.kt", "HomeWidgetPlugin.kt", "QuickTiles.kt"]) assert.strictEqual(fs.readFileSync(path.join(java, f), "utf8"), fs.readFileSync(path.join(__dirname, "android", f), "utf8"), "copy modules/home-widget/android/" + f);
  assert.match(fs.readFileSync(path.join(java, "MainActivity.java"), "utf8"), /registerPlugin\(HomeWidgetPlugin\.class\)/);
  const manifest = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
  for (const t of ["WaterTile", "WorkoutTile"]) assert.match(manifest, new RegExp('<service android:name="\\.' + t + '"[\\s\\S]*?BIND_QUICK_SETTINGS_TILE[\\s\\S]*?QS_TILE'));
  for (const [cls, info] of [["HomeWidget", "widget_today_info"], ["CompactWidget", "widget_compact_info"], ["WaterWidget", "widget_water_info"], ["WorkoutWidget", "widget_workout_info"]]) {
    assert.match(manifest, new RegExp(`<receiver android:name="\\.${cls}"[\\s\\S]*?APPWIDGET_UPDATE[\\s\\S]*?@xml/${info}"`), cls + " receiver");
    assert.ok(fs.existsSync(path.join(res, "xml", info + ".xml")), info);
  }
  const layouts = ["widget_today", "widget_today_short", "widget_compact", "widget_water", "widget_workout"].map(f => fs.readFileSync(path.join(res, "layout", f + ".xml"), "utf8"));
  const kt = fs.readFileSync(path.join(java, "HomeWidget.kt"), "utf8"), all = layouts.join("\n");
  for (const id of new Set(kt.match(/R\.id\.(\w+)/g).map(s => s.slice(5)))) assert.ok(all.includes(`@+id/${id}"`), "a layout has " + id);
  for (const name of new Set(kt.match(/R\.(layout|drawable)\.(\w+)/g))) { const [, kind, f] = name.split("."); assert.ok(fs.existsSync(path.join(res, kind, f + ".xml")), name); }
  for (const l of layouts) for (const tag of new Set(l.match(/<([A-Z]\w+)/g))) assert.ok(["<LinearLayout", "<FrameLayout", "<TextView", "<ImageView", "<ProgressBar"].includes(tag), tag + " is not a view a widget may use");
  for (const d of new Set(all.match(/@drawable\/(\w+)/g))) assert.ok(fs.existsSync(path.join(res, "drawable", d.slice(10) + ".xml")), d);
  const light = fs.readFileSync(path.join(res, "values/widget_colors.xml"), "utf8"), dark = fs.readFileSync(path.join(res, "values-night/widget_colors.xml"), "utf8");
  const names = t => (t.match(/name="(\w+)"/g) || []).sort();
  assert.deepStrictEqual(names(light), names(dark), "every widget colour has a dark-mode value");
  assert.match(fs.readFileSync(path.join(res, "values/strings.xml"), "utf8"), /widget_today_description[\s\S]*widget_workout_description/);
});
test("widget buttons: takeAction hands one known action to ctx.onAction once the data is ready", async () => {
  let pending = "add-water", ready = false; const ran = [];
  H._setPlugin({ takeAction: async () => { const a = pending; pending = null; return { action: a }; } });
  H.init.call(null, { onAction: a => ran.push(a), ready: () => ready });   // no document in node: init only stores ctx
  const p = H.runAction(); ready = true; assert.strictEqual(await p, "add-water");
  await new Promise(r => setTimeout(r, 300));
  assert.deepStrictEqual(ran, ["add-water"]);
  pending = "rm -rf"; assert.strictEqual(await H.takeAction(), null, "unknown actions are dropped");
  const res = path.join(ROOT, "android/app/src/main/res");
  assert.ok(fs.readFileSync(path.join(res, "layout/widget_today.xml"), "utf8").includes("widget_btn_workout"));
  assert.ok(fs.readFileSync(path.join(res, "layout/widget_water.xml"), "utf8").includes("widget_btn_water"));
  assert.ok(fs.readFileSync(path.join(res, "layout/widget_workout.xml"), "utf8").includes("widget_btn_workout"));
});

test("widget water: entries made safe, handed to ctx.onWater once", async () => {
  assert.deepStrictEqual(H.waterEntries([{ date: "2026-12-13", ml: 250, at: 5 }, { date: "bad", ml: 250 }, { date: "2026-12-13", ml: -1 }, { date: "2026-12-13", ml: 9999 }, null]),
    [{ date: "2026-12-13", ml: 250, at: 5 }, { date: "2026-12-13", ml: 2000, at: 0 }]);
  let queue = [{ date: "2026-12-13", ml: 250, at: 1 }, { date: "2026-12-13", ml: 250, at: 2 }]; const got = [];
  H._setPlugin({ takeWater: async () => { const e = queue; queue = []; return { entries: e }; } });
  H.init.call(null, { onWater: l => got.push(...l), ready: () => true });
  assert.strictEqual((await H.takeWater()).length, 2); assert.strictEqual((await H.takeWater()).length, 0);
  assert.deepStrictEqual(got.map(e => e.ml), [250, 250]);
  const kt = fs.readFileSync(path.join(__dirname, "android/HomeWidget.kt"), "utf8"), manifest = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.match(kt, /widget_btn_water, waterTap\(/, "water buttons add natively, they do not open Mizan");
  assert.match(manifest, /<receiver android:name="\.WaterTapReceiver" android:exported="false"/);
});
