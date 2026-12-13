// node --test modules/home-widget/home-widget.test.js
const test = require("node:test");
const assert = require("assert");
const fs = require("fs"), path = require("path");
const H = require("./home-widget.js");
const ROOT = path.join(__dirname, "../..");
const day = { date: "2026-12-06", kcalEaten: 870.4, kcalTarget: 2000, protein: 74.6, proteinGoal: 160, waterMl: 1500, waterGoalMl: 3500 };

test("numbers are whole and clamped", () => {
  assert.deepStrictEqual(H.numbers(day), { date: "2026-12-06", kcalEaten: 870, kcalTarget: 2000, protein: 75, proteinGoal: 160, waterMl: 1500, waterGoalMl: 3500 });
  assert.deepStrictEqual(H.numbers({ date: "x", kcalEaten: -5, waterMl: 1e9 }), { date: "", kcalEaten: 0, kcalTarget: 0, protein: 0, proteinGoal: 0, waterMl: 20000, waterGoalMl: 0 });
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
test("native pieces are in place: copies match, plugin registered, receiver and layout declared", () => {
  const java = path.join(ROOT, "android/app/src/main/java/com/azizfitness/app"), res = path.join(ROOT, "android/app/src/main/res");
  for (const f of ["HomeWidget.kt", "HomeWidgetPlugin.kt", "QuickTiles.kt"]) assert.strictEqual(fs.readFileSync(path.join(java, f), "utf8"), fs.readFileSync(path.join(__dirname, "android", f), "utf8"), "copy modules/home-widget/android/" + f);
  assert.match(fs.readFileSync(path.join(java, "MainActivity.java"), "utf8"), /registerPlugin\(HomeWidgetPlugin\.class\)/);
  const manifest = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
  for (const t of ["WaterTile", "WorkoutTile"]) assert.match(manifest, new RegExp('<service android:name="\\.' + t + '"[\\s\\S]*?BIND_QUICK_SETTINGS_TILE[\\s\\S]*?QS_TILE'));
  assert.match(manifest, /<receiver android:name="\.HomeWidget"[\s\S]*?APPWIDGET_UPDATE[\s\S]*?@xml\/widget_today_info/);
  const layout = fs.readFileSync(path.join(res, "layout/widget_today.xml"), "utf8"), kt = fs.readFileSync(path.join(java, "HomeWidget.kt"), "utf8");
  for (const id of kt.match(/R\.id\.(\w+)/g).map(s => s.slice(5))) assert.ok(layout.includes(`@+id/${id}"`), "layout has " + id);
  assert.deepStrictEqual([...new Set(layout.match(/<([A-Z]\w+)/g))].sort(), ["<LinearLayout", "<ProgressBar", "<TextView"], "only views a widget may use");
  for (const f of ["drawable/widget_bg.xml", "drawable/widget_bar.xml", "xml/widget_today_info.xml"]) assert.ok(fs.existsSync(path.join(res, f)), f);
  assert.match(fs.readFileSync(path.join(res, "values/strings.xml"), "utf8"), /widget_today_description/);
});
test("widget buttons: takeAction hands one known action to ctx.onAction once the data is ready", async () => {
  let pending = "add-water", ready = false; const ran = [];
  H._setPlugin({ takeAction: async () => { const a = pending; pending = null; return { action: a }; } });
  H.init.call(null, { onAction: a => ran.push(a), ready: () => ready });   // no document in node: init only stores ctx
  const p = H.runAction(); ready = true; assert.strictEqual(await p, "add-water");
  await new Promise(r => setTimeout(r, 300));
  assert.deepStrictEqual(ran, ["add-water"]);
  pending = "rm -rf"; assert.strictEqual(await H.takeAction(), null, "unknown actions are dropped");
  assert.ok(fs.readFileSync(path.join(ROOT, "android/app/src/main/res/layout/widget_today.xml"), "utf8").includes("widget_btn_workout"));
  assert.ok(fs.existsSync(path.join(ROOT, "android/app/src/main/res/drawable/widget_btn.xml")));
});
