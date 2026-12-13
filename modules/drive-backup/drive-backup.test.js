// Run: node --test modules/drive-backup/drive-backup.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const DB = require("./drive-backup.js");
const ROOT = path.join(__dirname, "../..");

const mem = {}; global.localStorage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };

test("due only when on and 7+ days since the last Drive backup", () => {
  const now = new Date(2026, 11, 13, 12);
  assert.equal(DB.due({ on: false }, now), false);
  assert.equal(DB.due({ on: true, last: null }, now), true);
  assert.equal(DB.due({ on: true, last: new Date(2026, 11, 10).toISOString() }, now), false);
  assert.equal(DB.due({ on: true, last: new Date(2026, 11, 6, 11).toISOString() }, now), true);
  assert.equal(DB.fileName(now), "Mizan backup 2026-12-13.json");
});

test("turning on asks Google once, uploads, stamps the backup; a lost permission is explained", async () => {
  const calls = []; let stamped = 0, granted = true;
  DB._setPlugin({ authorize: async o => { calls.push(["auth", o]); return { granted }; }, upload: async o => { calls.push(["up", o]); if (!granted) { const e = new Error("x"); e.code = "needs-consent"; throw e; } return { name: o.name }; }, revoke: async () => calls.push(["revoke"]) });
  const toasts = [];
  DB.init({ backupText: async () => "{\"v\":1}", ready: () => true, stamp: () => stamped++, toast: t => toasts.push(t), render: () => {} });
  await DB.handle({ dataset: { gdb: "toggle" } });
  assert.deepEqual(calls[0], ["auth", { interactive: true }]);
  assert.equal(calls[1][1].keep, 4); assert.match(calls[1][1].name, /^Mizan backup \d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(stamped, 1); assert.equal(DB.settings().on, true); assert.ok(DB.settings().last);
  assert.equal(await DB.run(), false, "not due again the same day");
  granted = false; assert.equal(await DB.run({ force: true }), false);
  assert.match(DB.settings().lastError, /removed/); assert.match(DB.html(), /removed/);
  await DB.handle({ dataset: { gdb: "toggle" } });
  assert.equal(DB.settings().on, false); assert.deepEqual(calls.at(-1), ["revoke"]);
  DB._setPlugin(null); assert.match(DB.html(), /Works in the Mizan Android app/);
});

test("native plugin: copy matches, registered, drive.file scope only", () => {
  const src = fs.readFileSync(path.join(__dirname, "android/DriveBackupPlugin.kt"), "utf8");
  assert.equal(fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/azizfitness/app/DriveBackupPlugin.kt"), "utf8"), src);
  assert.match(fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/azizfitness/app/MainActivity.java"), "utf8"), /registerPlugin\(DriveBackupPlugin\.class\)/);
  assert.deepEqual(src.match(/auth\/[a-z.]+/g), ["auth/drive.file"]);
});
