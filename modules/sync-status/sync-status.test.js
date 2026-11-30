// node --test modules/sync-status/sync-status.test.js
const test = require("node:test");
const assert = require("assert");
const SS = require("./sync-status.js");

const NOW = Date.parse("2026-11-30T08:00:00Z");
const mem = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m }; };
const backup = { lastBackup: "2026-11-25T10:00:00Z", ageDays: 5, due: false, label: "5 days ago" };

test("all confirmed: ok state, no retry button, last confirmation shown", () => {
  const s = SS.summarize({ mode: "sync", email: "a@b.c", online: true, outbox: [], logger: {}, lastConfirmed: NOW - 3 * 60e3, backup, now: NOW });
  assert.equal(s.state, "ok");
  assert.equal(s.lastConfirmedText, "3 min ago");
  assert.equal(s.canRetry, false);
  const h = SS.sheetHTML(s);
  assert.match(h, /Everything is confirmed in the cloud/);
  assert.match(h, /3 min ago/);
  assert.doesNotMatch(h, /syncretry/);
  assert.match(h, /data-act="backup"/);
});

test("waiting changes are counted per type and separated from cloud confirmation", () => {
  const outbox = [{ col: "days", id: "2026-11-30", op: "set", at: NOW }, { col: "days", id: "2026-11-29", op: "set", at: NOW }, { col: "weights", id: "2026-11-30", op: "set", at: NOW }];
  const s = SS.summarize({ mode: "sync", online: false, outbox, logger: { journal: [{ id: "w1", name: "Push A", end: NOW }] }, lastConfirmed: NOW - 2 * 3600e3, backup, now: NOW });
  assert.equal(s.state, "offline");
  assert.equal(s.total, 4);
  assert.equal(s.waiting, 4);
  assert.deepEqual(s.groups[0], { what: "Food and day log", n: 2 });
  assert.ok(s.groups.find(g => g.what === "Finished workout"));
  assert.equal(s.lastConfirmedText, "2 hours ago");
  assert.equal(s.canRetry, true);
  assert.match(SS.sheetHTML(s), /Saved on this phone, not yet confirmed/);
});

test("failed writes are listed with plain reasons; logger failure merges with its journal entry", () => {
  const outbox = [{ col: "prefs", id: "main", op: "set", at: NOW, err: "permission-denied: Missing or insufficient permissions" }];
  const logger = { journal: [{ id: "w1", name: "Lower A", end: NOW - 1000 }], failed: [{ path: "workouts/w1", err: "unavailable", at: NOW }, { path: "templates/t1", err: "boom", at: NOW }] };
  const s = SS.summarize({ mode: "sync", online: true, outbox, logger, now: NOW });
  assert.equal(s.state, "failed");
  assert.equal(s.failed, 3);           // prefs, the journaled workout, the template (workout not counted twice)
  assert.equal(s.total, 3);
  const reasons = s.failedItems.map(i => i.why);
  assert.ok(reasons.includes("the account refused it (signed out?)"));
  assert.ok(reasons.includes("no connection to the server"));
  assert.equal(s.lastConfirmedText, "not yet on this phone");
  assert.match(SS.sheetHTML(s), /Lower A/);
});

test("not signed in: phone-only state, no cloud wording, sign-in offered when possible", () => {
  const s = SS.summarize({ mode: "local", online: true, outbox: [], backup: { lastBackup: null, label: "No backup yet" }, now: NOW });
  assert.equal(s.state, "local");
  assert.equal(s.lastConfirmedText, null);
  assert.equal(s.canRetry, false);
  const h = SS.sheetHTML(s, { canSignIn: true });
  assert.match(h, /Saved on this phone only/);
  assert.match(h, /cloudsignin/);
});

test("retry message reports what the cloud confirmed and what is still on the phone", () => {
  const base = { mode: "sync", online: true, now: NOW };
  const before = SS.summarize({ ...base, outbox: [{ col: "days", id: "a" }, { col: "days", id: "b" }, { col: "runs", id: "c" }] });
  const allDone = SS.summarize({ ...base, outbox: [] });
  assert.equal(SS.retryMessage(before, allDone), "Done: all 3 changes are confirmed in the cloud.");
  const part = SS.summarize({ ...base, online: false, outbox: [{ col: "runs", id: "c" }] });
  assert.match(SS.retryMessage(before, part, { timedOut: true }), /^2 confirmed, 1 still saved on this phone only \(no connection yet\)/);
  assert.equal(SS.retryMessage(allDone, allDone), "Everything was already confirmed in the cloud.");
});

test("tracker keeps the newest confirmation and throttles storage writes", () => {
  let t = NOW; const st = mem();
  const tr = SS.tracker({ storage: st, now: () => t, every: 15000 });
  assert.equal(tr.lastConfirmed(), 0);
  tr.confirmed(); assert.equal(st.m[SS.KEY], String(NOW));
  t += 5000; tr.confirmed(); assert.equal(tr.lastConfirmed(), NOW + 5000); assert.equal(st.m[SS.KEY], String(NOW));
  t += 20000; tr.confirmed(); assert.equal(st.m[SS.KEY], String(NOW + 25000));
  assert.equal(SS.tracker({ storage: st }).lastConfirmed(), NOW + 25000);
});

test("escapes user text in the sheet", () => {
  const s = SS.summarize({ mode: "sync", email: "<b>x</b>", outbox: [{ col: "recipes", id: "<img>", err: "x" }], now: NOW });
  const h = SS.sheetHTML(s);
  assert.doesNotMatch(h, /<img>/); assert.doesNotMatch(h, /<b>x<\/b>/);
});
