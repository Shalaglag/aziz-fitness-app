// node --test modules/data-io/portable.test.js
// Portable backup: contents list, device settings, photo archive (zip) round trip, Android "Save to" sink,
// restore previews. Every record and image here is made up; nothing reads real data.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const DataIO = require("./data-io.js");

const root = path.join(__dirname, "..", "..");
const jpeg = tag => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from("fake-" + tag), 0xff, 0xd9])], { type: "image/jpeg" });
const fixture = () => ({
  days: { "2026-11-01": { date: "2026-11-01", food: [{ id: "f1", name: "Test oats", kcal: 300, p: 10, c: 50, f: 6, eaten: true }] } },
  weights: { "2026-11-01": { date: "2026-11-01", kg: 80 } },
  prefs: { main: { profile: { goalKg: 75 } } },
  lb_workouts: { w1: { id: "w1", name: "Test day", start: 1, exercises: [] } },
  lb_meta: { settings: { id: "settings" }, active: { id: "active", workout: { id: "live" } } },
  photos: { "2026-11-01": { date: "2026-11-01", front: "idb:a1", side: "idb:a2", waist: 84, align: { side: { x: 1, y: 0, s: 1 } }, at: 5 } },
});

// A sink that keeps everything in memory, like a file the user picked.
function memSink() { const parts = []; return { parts, closed: false, write: async b => { parts.push(b.slice()); }, close: async function () { this.closed = true; }, blob() { return new Blob(this.parts); } }; }

test("contents lists every non-empty section with counts and says what is not included", () => {
  const c = DataIO.contents(fixture(), { device: { "aziz-cut-theme": "dark", "other-key": "x" } });
  const by = Object.fromEntries(c.rows.map(r => [r.col, r.count]));
  assert.equal(by.lb_meta, 1, "the in-progress workout is not counted");
  assert.equal(by.photos, 1);
  assert.equal(c.total, 6);
  assert.deepEqual(c.device, ["Theme"]);
  assert.ok(c.notIncluded.some(t => /photo archive/i.test(t)));
  assert.ok(c.notIncluded.some(t => /sign-in/i.test(t)));
});

test("backup carries this phone's look settings; restore fills only unset ones unless replacing", async () => {
  const b = DataIO.makeBackup(fixture(), { device: { "aziz-cut-theme": "dark", "aziz-cut-scale": "1.1", junk: "no" } });
  assert.deepEqual(b.device, { "aziz-cut-theme": "dark", "aziz-cut-scale": "1.1" });
  const r = DataIO.readBackup(JSON.stringify(b));
  const merge = DataIO.planRestore(r, {}, { device: { "aziz-cut-theme": "light" } });
  assert.deepEqual(merge.device, { "aziz-cut-scale": "1.1" });
  const rep = DataIO.planRestore(r, {}, { mode: "replace", device: { "aziz-cut-theme": "light" } });
  assert.deepEqual(rep.device, { "aziz-cut-theme": "dark", "aziz-cut-scale": "1.1" });
  const set = {};
  await DataIO.applyPlan(merge, { put: async () => {}, remove: async () => {}, setDevice: (k, v) => { set[k] = v; } });
  assert.deepEqual(set, { "aziz-cut-scale": "1.1" });
});

test("restore preview: table per section, photo records left for the photo archive, nothing overwritten in merge", () => {
  const b = DataIO.readBackup(JSON.stringify(DataIO.makeBackup(fixture())));
  const current = { weights: { "2026-11-01": { date: "2026-11-01", kg: 79.5 }, "2026-11-02": { date: "2026-11-02", kg: 79.4 } } };
  const p = DataIO.planRestore(b, current, { mode: "merge" });
  assert.ok(!p.writes.some(w => w.col === "photos"), "photo records are never written from the JSON backup");
  assert.deepEqual(p.skipped, [{ col: "photos", count: 1 }]);
  const w = p.table.find(r => r.col === "weights");
  assert.deepEqual([w.inBackup, w.have, w.add, w.change, w.remove], [1, 2, 0, 0, 0]);
  assert.ok(!p.writes.some(x => x.col === "weights"), "your weigh-in stays");
  const rep = DataIO.planRestore(b, current, { mode: "replace" });
  assert.equal(rep.table.find(r => r.col === "weights").remove, 1);
  assert.ok(!rep.deletes.some(d => d.col === "photos"));
});

test("zip writer output reads back, CRC-checked; damaged entries and non-zips are refused", async () => {
  const sink = memSink(), z = DataIO.zipWriter(sink, new Date(2026, 10, 30, 8, 0));
  await z.add("a.txt", "hello"); await z.add("photos/ü.jpg", new Uint8Array([1, 2, 3]));
  const res = await z.finish();
  assert.equal(res.files, 2); assert.ok(sink.closed);
  const blob = sink.blob();
  assert.equal(blob.size, res.bytes);
  const r = await DataIO.readZip(blob);
  assert.deepEqual(r.names(), ["a.txt", "photos/ü.jpg"]);
  assert.equal(new TextDecoder().decode(await r.bytes("a.txt")), "hello");
  assert.deepEqual(Array.from(await r.bytes("photos/ü.jpg")), [1, 2, 3]);
  // flip one byte of "hello"
  const bytes = new Uint8Array(await blob.arrayBuffer()); bytes[30 + 5] ^= 0xff;
  await assert.rejects(() => DataIO.readZip(new Blob([bytes])).then(x => x.bytes("a.txt")), /damaged/);
  await assert.rejects(() => DataIO.readZip(new Blob(["not a zip at all"])), /isn't a zip/);
});

test("photo archive round trip to an empty phone: every image, waist and line-up arrive; unreadable images are listed", async () => {
  const blobs = { "idb:a1": jpeg("front"), "idb:a2": jpeg("side") };
  const records = Object.assign(fixture().photos, { "2026-11-08": { date: "2026-11-08", back: "idb:gone", at: 9 } });
  const sink = memSink();
  const out = await DataIO.writePhotoArchive(records, { getBlob: async ref => blobs[ref] || null, sink, now: new Date(2026, 10, 30) });
  assert.equal(out.images, 2); assert.deepEqual(out.missing, ["2026-11-08 back"]);
  assert.equal(DataIO.photoArchiveFilename(new Date(2026, 10, 30)), "mizan-photos-2026-11-30.zip");

  const archive = await DataIO.readPhotoArchive(sink.blob());
  const plan = DataIO.planPhotoRestore(archive, {});
  assert.equal(plan.add, 2); assert.equal(plan.newDays, 1);
  assert.ok(plan.warnings.some(w => /couldn't be read/.test(w)));

  const store = {}, saved = {}; let n = 0;
  const images = await DataIO.applyPhotoRestore(plan, archive, {
    saveBlob: async b => { const ref = "idb:new" + (++n); store[ref] = new Uint8Array(await b.arrayBuffer()); return ref; },
    put: async (d, doc) => { saved[d] = doc; }, current: async () => saved,
  });
  assert.equal(images, 2);
  const day = saved["2026-11-01"];
  assert.equal(day.waist, 84); assert.deepEqual(day.align, { side: { x: 1, y: 0, s: 1 } });
  assert.deepEqual(Array.from(store[day.front]), Array.from(new Uint8Array(await blobs["idb:a1"].arrayBuffer())));
});

test("photo restore never replaces a photo already on this phone", async () => {
  const sink = memSink();
  await DataIO.writePhotoArchive(fixture().photos, { getBlob: async () => jpeg("x"), sink });
  const archive = await DataIO.readPhotoArchive(sink.blob());
  const mine = { "2026-11-01": { date: "2026-11-01", front: "idb:mine", waist: 83, at: 1 } };
  const plan = DataIO.planPhotoRestore(archive, mine);
  assert.equal(plan.add, 1); assert.equal(plan.kept, 1);
  const saved = {};
  await DataIO.applyPhotoRestore(plan, archive, { saveBlob: async () => "idb:in", put: async (d, doc) => { saved[d] = doc; }, current: async () => mine });
  assert.equal(saved["2026-11-01"].front, "idb:mine");
  assert.equal(saved["2026-11-01"].side, "idb:in");
  assert.equal(saved["2026-11-01"].waist, 83, "your waist stays");
});

test("a zip that isn't a photo archive is refused with a clear message", async () => {
  const sink = memSink(), z = DataIO.zipWriter(sink); await z.add("x.txt", "x"); await z.finish();
  await assert.rejects(() => DataIO.readPhotoArchive(sink.blob()), /isn't a Mizan photo archive/);
});

test("Android sink: picker cancel gives null; big files go in base64 chunks that rebuild the same bytes", async () => {
  const cancel = { create: async () => { const e = new Error("Not saved"); e.code = "cancelled"; throw e; } };
  assert.equal(await DataIO.fileSink(cancel, "a.json", "application/json"), null);
  const got = [], calls = [];
  const plugin = { create: async o => { calls.push(["create", o]); return { id: "f1", name: "picked.zip" }; }, write: async o => { got.push(Buffer.from(o.data, "base64")); }, close: async o => { calls.push(["close", o.id]); }, abort: async () => calls.push(["abort"]) };
  const sink = await DataIO.fileSink(plugin, "mizan-photos.zip", "application/zip");
  const big = new Uint8Array(2_000_000).map((_, i) => i % 251);
  for (let i = 0; i < big.length; i += 300_000) await sink.write(big.subarray(i, i + 300_000));
  await sink.close();
  assert.ok(got.length >= 2, "written in more than one chunk");
  assert.deepEqual(Buffer.concat(got), Buffer.from(big));
  assert.deepEqual(calls[0], ["create", { filename: "mizan-photos.zip", mime: "application/zip" }]);
  assert.deepEqual(calls.at(-1), ["close", "f1"]);
});

test("FileSave plugin: source matches the compiled copy and MainActivity registers it", () => {
  const src = fs.readFileSync(path.join(__dirname, "android/FileSavePlugin.kt"), "utf8");
  const built = fs.readFileSync(path.join(root, "android/app/src/main/java/com/azizfitness/app/FileSavePlugin.kt"), "utf8");
  assert.equal(built, src);
  assert.match(fs.readFileSync(path.join(root, "android/app/src/main/java/com/azizfitness/app/MainActivity.java"), "utf8"), /registerPlugin\(FileSavePlugin\.class\)/);
  assert.match(src, /ACTION_CREATE_DOCUMENT/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8"), /WRITE_EXTERNAL_STORAGE/, "no storage permission needed");
});

// The card in a phone-sized Chromium: save (and cancel), photo archive out and back in, restore preview, signed in and out.
test("card at 360 px: save, cancel, photo archive round trip and restore preview (signed in and signed out)", { timeout: 60000 }, async () => {
  let chromium; try { ({ chromium } = require("playwright")); } catch (e) { return; }
  const browser = await chromium.launch();
  try {
    for (const signedIn of [true, false]) {
      const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
      await page.setContent(`<!doctype html><html><head><style>:root{--muted:#666;--line:#ddd;--surface:#fff;--ink:#111;--accent:#246;--accent-ink:#fff;--bad:#b00;--warn:#a60;--good:#070;--sunk:#f6f6f6}body{margin:0;padding:16px;font:15px system-ui}</style></head><body><div id="host"></div></body></html>`);
      await page.addScriptTag({ path: path.join(__dirname, "data-io.js") });
      const res = await page.evaluate(async (signedIn) => {
        const snap = { days: { "2026-11-01": { date: "2026-11-01", food: [] } }, weights: { "2026-11-01": { date: "2026-11-01", kg: 80 } }, prefs: { main: {} },
          photos: {} };
        const files = []; let cancelNext = false;
        const openFile = async (name, mime) => { if (cancelNext) { cancelNext = false; return null; } const parts = []; return { write: async b => parts.push(b.slice()), close: async () => files.push({ name, blob: new Blob(parts, { type: mime }) }), abort: async () => {} }; };
        const photoDocs = { "2026-11-01": { date: "2026-11-01", front: "idb:t1", at: 1 } }, blobs = { "idb:t1": new Blob([new Uint8Array([255, 216, 1, 2, 255, 217])]) };
        const target = {}; let photoTarget = photoDocs;
        const host = document.getElementById("host");
        const inst = DataIO.mount(host, {
          snapshot: () => snap, put: async (c, id, d) => { (snap[c] = snap[c] || {})[id] = d; }, remove: async (c, id) => { delete snap[c][id]; },
          openFile, device: () => ({ "aziz-cut-theme": "dark" }), setDevice: () => {},
          where: () => signedIn ? "your account (it syncs to your other devices)" : "this phone only (you aren't signed in)",
          photos: { list: async () => JSON.parse(JSON.stringify(photoTarget)), getBlob: async r => blobs[r] || null, saveBlob: async b => { const k = "idb:n" + Object.keys(blobs).length; blobs[k] = b; return k; }, put: async (d, doc) => { photoTarget[d] = doc; } },
        });
        const click = sel => host.querySelector(sel).click();
        const wait = () => new Promise(r => setTimeout(r, 60));
        await wait();
        const out = {};
        out.contents = host.querySelector(".dio-list").textContent;
        // cancel the save screen: no stamp
        cancelNext = true; click('[data-dio="backup"]'); await wait();
        out.cancelMsg = host.querySelector('[role="alert"]').textContent; out.stampAfterCancel = !!snap.prefs.main.lastBackup;
        click('[data-dio="backup"]'); await wait();
        out.saved = files.map(f => f.name); out.stamped = !!snap.prefs.main.lastBackup;
        const backupText = await files[0].blob.text();
        // photo archive out
        click('[data-dio="pexport"]'); await wait(); await wait();
        out.photoMsg = host.querySelector(".dio-sec [role=status]").textContent;
        const zip = files.find(f => /\.zip$/.test(f.name));
        // restore it into an empty "new phone"
        photoTarget = {};
        const dt = new DataTransfer(); dt.items.add(new File([zip.blob], zip.name, { type: "application/zip" }));
        const pin = host.querySelector('input[data-dio="pfile"]'); pin.files = dt.files; pin.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(); await wait();
        out.photoPlan = host.querySelector(".dio-sec .dio-plan").textContent.replace(/\s+/g, " ");
        click('[data-dio="papply"]'); await wait(); await wait();
        out.restoredPhoto = !!(photoTarget["2026-11-01"] && photoTarget["2026-11-01"].front);
        // restore preview of the JSON backup into an empty account, then cancel
        delete snap.weights["2026-11-01"];
        const dt2 = new DataTransfer(); dt2.items.add(new File([backupText], "fitness-backup.json", { type: "application/json" }));
        const fin = host.querySelector('input[data-dio="file"]'); fin.files = dt2.files; fin.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(); await wait();
        out.preview = host.querySelector(".dio-plan").textContent.replace(/\s+/g, " ");
        out.hasTable = !!host.querySelector(".dio-tbl");
        out.scrollW = document.documentElement.scrollWidth;
        click('[data-dio="cancel"]'); await wait();
        out.afterCancel = !!host.querySelector(".dio-plan"); out.weightBack = !!snap.weights["2026-11-01"];
        inst.refresh();
        return out;
      }, signedIn);
      assert.match(res.contents, /Weigh-ins\s*1/);
      assert.match(res.contents, /Theme/);
      assert.match(res.cancelMsg, /Not saved/);
      assert.equal(res.stampAfterCancel, false, "a cancelled save is not counted as a backup");
      assert.equal(res.stamped, true);
      assert.match(res.saved[0], /^fitness-backup-\d{4}-\d{2}-\d{2}\.json$/);
      assert.match(res.photoMsg, /1 photo from 1 day/);
      assert.match(res.photoPlan, /1 photo to add/);
      assert.equal(res.restoredPhoto, true);
      assert.match(res.preview, /Weigh-ins/);
      assert.ok(res.hasTable);
      assert.match(res.preview, signedIn ? /your account/ : /this phone only/);
      assert.ok(res.scrollW <= 360, "no sideways scroll at 360 px (got " + res.scrollW + ")");
      assert.equal(res.afterCancel, false); assert.equal(res.weightBack, false, "cancel saved nothing");
      if (process.env.DIO_SHOT && signedIn) {
        // the preview is gone after cancel; show the card with the photo section for the screenshot
        await page.screenshot({ path: process.env.DIO_SHOT, fullPage: true });
      }
      await page.close();
    }
  } finally { await browser.close(); }
});
