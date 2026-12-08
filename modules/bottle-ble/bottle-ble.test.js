const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const BottleBle = require("./bottle-ble.js");
const HC = require("../health-connect/health-connect.js");

const rec = (y, mo, d, h, mi, s, ml, extra = 0) => [y - 2000, mo, d, h, mi, s, extra, ml, 1, 2, 3, 4, 5];
const hex = b => b.map(x => x.toString(16).padStart(2, "0")).join("");
const NOW = new Date(2026, 11, 8, 19, 0, 0);

function store() {
  const days = {}; const puts = [];
  return { days, puts, getDay: d => days[d], put: (c, d, v) => { days[d] = v; puts.push(d); } };
}
function memory() { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m }; }

test("a live sip (6-byte header) and a history replay (length, type) are both read", () => {
  const live = [0xAA, 1, 2, 3, 4, 5, ...rec(2026, 12, 8, 18, 30, 5, 42)];
  assert.deepStrictEqual(BottleBle.parsePacket(live).records.map(r => [r.date, r.time, r.ml]), [["2026-12-08", "18:30:05", 42]]);
  const body = [...rec(2026, 12, 7, 9, 0, 0, 120), ...rec(2026, 12, 8, 8, 15, 30, 200)];
  const hist = [body.length + 1, 7, ...body];
  const p = BottleBle.parsePacket(hex(hist));
  assert.strictEqual(p.header, 2);
  assert.deepStrictEqual(p.records.map(r => r.ml), [120, 200]);
});

test("bytes that are not a date, time and sip are refused, never guessed", () => {
  assert.strictEqual(BottleBle.parsePacket([1, 2, 3]).ok, false);
  assert.strictEqual(BottleBle.parsePacket([0, 0, 0, 0, 0, 0, ...rec(2026, 13, 8, 18, 30, 5, 42)]).ok, false, "month 13");
  assert.strictEqual(BottleBle.parsePacket([0, 0, 0, 0, 0, 0, ...rec(2026, 2, 31, 18, 30, 5, 42)]).ok, false, "31 February");
  assert.strictEqual(BottleBle.parsePacket([0, 0, 0, 0, 0, 0, ...rec(2026, 12, 8, 18, 30, 5, 0)]).ok, false, "0 ml");
  assert.strictEqual(BottleBle.parsePacket("").ok, false);
});

test("ingest: each sip counted once however often the bottle replays it; the day field keeps its shape", () => {
  const s = store();
  const sips = BottleBle.parsePacket([0, 0, 0, 0, 0, 0, ...rec(2026, 12, 8, 8, 0, 0, 100), ...rec(2026, 12, 8, 9, 0, 0, 150)]).records;
  let r = BottleBle.ingest(sips, { HC, getDay: s.getDay, put: s.put, now: NOW });
  assert.deepStrictEqual([r.imported, r.days, r.todayMl], [2, 1, 250]);
  r = BottleBle.ingest(sips.concat(BottleBle.parsePacket([0, 0, 0, 0, 0, 0, ...rec(2026, 12, 8, 10, 0, 0, 50)]).records), { HC, getDay: s.getDay, put: s.put, now: NOW });
  assert.deepStrictEqual([r.imported, r.todayMl], [1, 300]);
  const w = s.days["2026-12-08"].waterh;
  assert.strictEqual(w.ml, 300); assert.strictEqual(w.source, "bottle-ble"); assert.ok(w.at);
  assert.deepStrictEqual(Object.keys(w.records).sort(), ["ble:2026-12-08T08:00:00", "ble:2026-12-08T09:00:00", "ble:2026-12-08T10:00:00"]);
  r = BottleBle.ingest(sips, { HC, getDay: s.getDay, put: s.put, now: NOW });
  assert.strictEqual(r.imported, 0); assert.strictEqual(s.puts.length, 2, "an unchanged day is not written again");
});

test("ingest: manual water is untouched, a fuller day from another feed is kept, a wrong bottle clock is ignored", () => {
  const s = store();
  s.days["2026-12-08"] = { water: 500, food: [1] };
  s.days["2026-12-07"] = { waterh: { ml: 900, at: "x", source: "google-health", records: { "gh:1": { ml: 900, s: 1, e: 1, o: "", m: 0 } } } };
  s.days["2026-12-06"] = { waterh: { ml: 100, at: "x", source: "paste" } };
  const sips = [rec(2026, 12, 8, 8, 0, 0, 100), rec(2026, 12, 7, 8, 0, 0, 200), rec(2026, 12, 6, 8, 0, 0, 250), rec(2025, 1, 1, 8, 0, 0, 90), rec(2027, 6, 1, 8, 0, 0, 90)]
    .map(b => BottleBle.parseRecord(b, 0));
  const r = BottleBle.ingest(sips, { HC, getDay: s.getDay, put: s.put, now: NOW });
  assert.strictEqual(s.days["2026-12-08"].water, 500); assert.deepStrictEqual(s.days["2026-12-08"].food, [1]); assert.strictEqual(s.days["2026-12-08"].waterh.ml, 100);
  assert.strictEqual(s.days["2026-12-07"].waterh.source, "google-health", "Fitbit knew more about that day");
  assert.strictEqual(s.days["2026-12-06"].waterh.source, "bottle-ble"); assert.strictEqual(s.days["2026-12-06"].waterh.ml, 250);
  assert.strictEqual(Object.keys(s.days).length, 3); assert.strictEqual(r.skipped, 3);
});

function fakePlugin() {
  const p = { calls: [], packets: [], session: 77, state: "listening", listeners: {},
    requestAccess: async () => { p.calls.push("ask"); return { granted: p.grant !== false }; },
    start: async a => { p.calls.push("start:" + (a.address || "")); return { state: p.state, address: "AA:BB", name: "WATERH-1" }; },
    read: async a => { p.calls.push("read"); return { state: p.state, address: "AA:BB", name: "WATERH-1", session: p.session, packets: p.packets.filter(x => a.session !== p.session || x.seq > a.after) }; },
    stop: async () => { p.calls.push("stop"); }, addListener: (e, f) => { p.listeners[e] = f; } };
  return p;
}

test("create: nothing happens for an account that is not offered it; offered + connect reads, files and remembers", async () => {
  const s = store(), storage = memory(), plugin = fakePlugin(); let uid = "u1", sips = 0;
  const b = BottleBle.create({ plugin, storage, HC, getDay: s.getDay, put: s.put, uid: () => uid, now: () => NOW, onSips: () => sips++ });
  assert.strictEqual(b.html({}), ""); assert.strictEqual((await b.enable()).error, "Not available on this account.");
  await b.resume(); assert.deepStrictEqual(plugin.calls, []);
  b.setFlag(true);
  assert.match(b.html({}), /Connect the bottle/); assert.strictEqual(b.owns(), false);
  plugin.grant = false; assert.match((await b.enable()).error, /Nearby devices/); assert.strictEqual(b.enabled(), false);
  plugin.grant = true;
  plugin.packets = [{ seq: 1, at: NOW.getTime(), hex: hex([0, 0, 0, 0, 0, 0, ...rec(2026, 12, 8, 18, 0, 0, 80)]) }, { seq: 2, at: NOW.getTime(), hex: "0102" }];
  const r = await b.enable();
  assert.strictEqual(r.imported, 1); assert.strictEqual(sips, 1); assert.strictEqual(b.owns(), true);
  assert.strictEqual(s.days["2026-12-08"].waterh.ml, 80);
  const card = b.html(s.days["2026-12-08"]);
  assert.match(card, /Bottle connected · 1 sip today \(0\.08 L\)/); assert.match(card, /12-08 18:00 80 ml/); assert.match(card, /not understood/);
  // a live sip: the native side says "packet", only the new one is read
  plugin.packets.push({ seq: 3, at: NOW.getTime(), hex: hex([0, 0, 0, 0, 0, 0, ...rec(2026, 12, 8, 18, 30, 0, 60)]) });
  plugin.listeners.packet({ seq: 3 }); await b.drain();
  assert.strictEqual(s.days["2026-12-08"].waterh.ml, 140);
  // the app restarted natively (new session): everything is replayed, nothing doubles
  plugin.session = 78; plugin.packets = plugin.packets.map((p, i) => Object.assign({}, p, { seq: i + 1 }));
  await b.resume(); assert.strictEqual(s.days["2026-12-08"].waterh.ml, 140);
  assert.ok(plugin.calls.includes("start:AA:BB"), "the bottle's address is remembered for the next connection");
  // another account on the same phone sees nothing and the connection stops
  uid = "u2"; b.accountChanged();
  assert.strictEqual(b.html({}), ""); assert.ok(plugin.calls.includes("stop"));
  uid = "u1"; b.setFlag(true); assert.strictEqual(b.enabled(), false, "has to be connected again");
});

test("create: a batch split over two notifications is glued; Turn off and a service rollback stop the listening", async () => {
  const s = store(), storage = memory(), plugin = fakePlugin();
  const b = BottleBle.create({ plugin, storage, HC, getDay: s.getDay, put: s.put, uid: () => "u1", now: () => NOW });
  b.setFlag(true);
  const whole = [0, 0, 0, 0, 0, 0, ...rec(2026, 12, 8, 7, 0, 0, 30), ...rec(2026, 12, 8, 7, 30, 0, 40)];
  plugin.packets = [{ seq: 1, at: 1000, hex: hex(whole.slice(0, 20)) }, { seq: 2, at: 1100, hex: hex(whole.slice(20)) }];
  await b.enable();
  assert.strictEqual(s.days["2026-12-08"].waterh.ml, 70);
  b.setFlag(false); assert.ok(plugin.calls.includes("stop")); assert.strictEqual(b.html({}), ""); assert.strictEqual(b.owns(), false);
  assert.strictEqual(s.days["2026-12-08"].waterh.ml, 70, "logged water stays");
  b.setFlag(true); plugin.calls.length = 0; b.disable();
  assert.deepStrictEqual(plugin.calls, ["stop"]); assert.match(b.html({}), /Connect the bottle/);
});

test("sips above 255 ml use both bytes; bottle info, log and battery replies are told apart from sips", () => {
  const big = [0x50, 0x54, 0, 13, 13, 6, 26, 12, 8, 18, 30, 5, 0x01, 0x2c, 0, 0, 1, 95, 0];
  assert.deepStrictEqual(BottleBle.parsePacket(big).records.map(r => r.ml), [300]);
  assert.strictEqual(BottleBle.parsePacket([0x50, 0x54, 0, 13, 13, 6, 26, 12, 8, 18, 30, 5, 0x20, 0, 0, 0, 1, 95, 0]).ok, false, "8 litres in one sip");
  const info = [0x52, 0x50, 0, 0x27, 0, 0xff, 88, 0, 0, 26, 12, 8, 19, 0, 0].concat(new Array(17).fill(0));
  const i = BottleBle.parsePacket(info);
  assert.deepStrictEqual([i.kind, i.battery, i.clockMs, i.records.length], ["info", 88, NOW.getTime(), 0]);
  assert.strictEqual(BottleBle.parsePacket([0x52, 0x50, 0, 4, 3, 6, 1]).hasData, true);
  assert.strictEqual(BottleBle.parsePacket([0x52, 0x50, 0, 4, 3, 6, 0]).hasData, false);
  assert.deepStrictEqual([BottleBle.parsePacket([0x52, 0x54, 0, 3, 2, 2, 71]).kind, BottleBle.parsePacket([0x52, 0x54, 0, 3, 2, 2, 71]).battery], ["battery", 71]);
  assert.strictEqual(BottleBle.CMD.clock(new Date(2026, 11, 8, 19, 5, 9)), "5054000807031a0c08130509");
  assert.strictEqual(BottleBle.CMD.goal(3500), "5054000403050dac"); assert.strictEqual(BottleBle.CMD.today(1250), "50540004030404e2"); assert.strictEqual(BottleBle.CMD.ack(26), "525000040306001a");
});

// A bottle that answers commands: info (with a clock that can be wrong), then its saved sips.
function talkingBottle({ clock = NOW, saved = [], junk = false } = {}) {
  const p = fakePlugin(); p.writes = []; let seq = 0;
  const push = bytes => p.packets.push({ seq: ++seq, at: NOW.getTime(), hex: hex(bytes) });
  p.saved = saved; p.clock = clock;
  p.write = async ({ hex: h }) => {
    p.writes.push(h);
    if (h === "47540001ff") push([0x52, 0x50, 0, 0x27, 0, 0xff, 64, 0, 0, p.clock.getFullYear() - 2000, p.clock.getMonth() + 1, p.clock.getDate(), p.clock.getHours(), p.clock.getMinutes(), p.clock.getSeconds()].concat(new Array(17).fill(0)));
    if (h === "4754000106") {
      push([0x52, 0x50, 0, 4, 3, 6, p.saved.length ? 1 : 0]);
      p.saved.forEach((r, i) => push((i ? [13, 6] : [0x50, 0x54, 0, p.saved.length * 13, 13, 6]).concat(r)));
      if (junk) push([9, 9, 9]);
    }
    if (h.startsWith("525000040306")) p.saved = [];
  };
  return p;
}

test("the bottle's screen follows Mizan: clock corrected when off, goal sent once, sips collected and acknowledged, today's total pushed", async () => {
  const s = store(), storage = memory(); s.days["2026-12-08"] = { water: 500 };
  const plugin = talkingBottle({ clock: new Date(NOW.getTime() - 10 * 60000), saved: [rec(2026, 12, 8, 9, 0, 0, 200), rec(2026, 12, 8, 10, 0, 0, 44, 1)] });
  let goal = 3000;
  const b = BottleBle.create({ plugin, storage, HC, getDay: s.getDay, put: s.put, uid: () => "u1", now: () => NOW, wait: async () => {},
    todayMl: () => (s.days["2026-12-08"].water || 0) + ((s.days["2026-12-08"].waterh || {}).ml || 0), goalMl: () => goal });
  b.setFlag(true); await b.enable();
  assert.deepStrictEqual(plugin.writes, ["47540001ff", "5054000807031a0c08130000", "5054000403050bb8", "50540004030401f4", "4754000106", "525000040306001a", "50540004030403e8"]);
  assert.strictEqual(s.days["2026-12-08"].waterh.ml, 500, "200 + 300 (two-byte amount)"); assert.strictEqual(s.days["2026-12-08"].water, 500);
  assert.match(b.html(s.days["2026-12-08"]), /screen follows Mizan: goal 3\.0 L · bottle battery 64%/);
  // next round: the clock is right, the goal unchanged, nothing saved: only the two questions are asked
  plugin.writes.length = 0; plugin.clock = NOW; await b.sync();
  assert.deepStrictEqual(plugin.writes, ["47540001ff", "4754000106"]);
  // water logged by hand in Mizan and a training-day target reach the bottle on the next tick
  plugin.writes.length = 0; s.days["2026-12-08"].water = 750; goal = 3500; b.tick(); await b.sync();
  assert.ok(plugin.writes.includes("5054000403050dac")); assert.ok(plugin.writes.includes("50540004030404e2"));
  plugin.writes.length = 0; b.tick(); await b.sync(); assert.deepStrictEqual(plugin.writes.filter(w => w.startsWith("5054")), [], "nothing changed, nothing sent");
});

test("the bottle is only told to forget its sips when every byte was understood", async () => {
  const s = store(), storage = memory();
  const plugin = talkingBottle({ saved: [rec(2026, 12, 8, 9, 0, 0, 200)], junk: true });
  const b = BottleBle.create({ plugin, storage, HC, getDay: s.getDay, put: s.put, uid: () => "u1", now: () => NOW, wait: async () => {}, todayMl: () => 0, goalMl: () => 3000 });
  b.setFlag(true); await b.enable();
  assert.strictEqual(s.days["2026-12-08"].waterh.ml, 200, "the sip that was understood is still logged");
  assert.strictEqual(plugin.writes.some(w => w.startsWith("525000040306")), false);
  assert.strictEqual(plugin.writes.some(w => w.startsWith("505400080703")), false, "a right clock is left alone");
});

test("native: the compiled copy matches, the plugin is registered and the Bluetooth permissions are declared", () => {
  const root = path.join(__dirname, "../.."), java = path.join(root, "android/app/src/main/java/com/azizfitness/app");
  assert.equal(fs.readFileSync(path.join(java, "WaterBottlePlugin.kt"), "utf8"), fs.readFileSync(path.join(__dirname, "android/WaterBottlePlugin.kt"), "utf8"), "copy modules/bottle-ble/android/WaterBottlePlugin.kt into " + java);
  assert.match(fs.readFileSync(path.join(java, "MainActivity.java"), "utf8"), /registerPlugin\(WaterBottlePlugin\.class\)/);
  const manifest = fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.match(manifest, /BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation"/); assert.match(manifest, /BLUETOOTH_CONNECT/);
  assert.match(manifest, /bluetooth_le" android:required="false"/);
});
