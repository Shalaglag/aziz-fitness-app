/* Weigh-in reminders (opt-in) for Mizan on Android.
 * OFF by default for new and existing users: nothing is scheduled, no permission is asked and no native call is made
 * until the person turns the switch on in Settings › Reminders. Turning it off cancels the scheduled reminder.
 *
 * The reminder says "Log your weight." with a "Log weight" direct-reply action. The reply is handled natively
 * (android/WeighInReceiver.kt) while the web view sleeps: it validates the number, stores it in the app's own
 * SharedPreferences queue and only then shows "Weight saved" with Undo. The number never appears in any notification.
 * This module replays that queue into the weight log (`weights/{date}` = {date, kg}) when Mizan is opened, resumed, or
 * right away when the app is alive. Replaying is idempotent (each entry has an id; its state is kept in localStorage),
 * and an Undo pressed after the entry was replayed puts the day's previous weigh-in back.
 *
 * Plain JS, no imports. Browser global `WeighInRemind` or CommonJS.
 * API:
 *   WeighInRemind.DEFAULTS / SUGGESTED / settings() / save(s)    settings live on this phone only (localStorage)
 *   WeighInRemind.parseWeight(text, unit) -> {ok, kg, value, unit} | {ok:false, error}
 *   WeighInRemind.nextFire(settings, nowMs) -> ms of the next reminder (local time) or 0
 *   WeighInRemind.applyEntries(entries, weights, state, io) -> {applied, reverted, changed}   (pure-ish, for tests)
 *   WeighInRemind.html() / css / bind(ctx) / init(ctx) / onRender()
 *       ctx: {openWeight() (show the weight box on Today), weights:()=>S.docs.weights, put(col,id,data,opts), remove(col,id), ready:()=>bool, toast(msg), render(),
 *             defaultUnit:()=>"kg"|"lb", today:()=>"YYYY-MM-DD"}
 *   WeighInRemind._setPlugin(fake)  test hook (also lets the whole-app test run without a phone)
 * Native plugin "WeighIn" (android/WeighInPlugin.kt): configure({on,days,hour,minute,unit}), requestNotify(),
 * take() -> {entries}, takeOpen() -> {open}, forget({ids}), setLogged({date}); event "changed".
 */
const WeighInRemind = (() => {
  const KEY = "mizan-weighin-remind", STATE = "mizan-weighin-applied";
  const DAY_LABELS = [["1", "Mon"], ["2", "Tue"], ["3", "Wed"], ["4", "Thu"], ["5", "Fri"], ["6", "Sat"], ["0", "Sun"]];
  const SUGGESTED = { days: [1, 4], time: "08:30" };           // Monday and Thursday, 8:30 a.m.
  const DEFAULTS = { on: false, days: SUGGESTED.days.slice(), time: SUGGESTED.time, unit: "" };
  const LIMITS = { kg: [30, 250], lb: [66, 551] };
  const LB = 0.45359237;
  const DUP_MS = 2 * 60 * 1000;                                // same number twice within 2 minutes = one entry

  let ctx = null, testPlugin = null, pending = null, lastLogged = null, bound = false, busy = false;

  const pad = n => String(n).padStart(2, "0");
  const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || ""));
  const ls = () => { try { return window.localStorage; } catch (e) { return null; } };
  const readJSON = k => { try { const s = ls(); return s ? JSON.parse(s.getItem(k) || "null") : null; } catch (e) { return null; } };
  const writeJSON = (k, v) => { try { const s = ls(); if (s) s.setItem(k, JSON.stringify(v)); } catch (e) { } };
  const isoLocal = ms => { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };

  function normalise(s) {
    const o = Object.assign({}, DEFAULTS, s || {});
    o.on = o.on === true;
    o.days = [...new Set((Array.isArray(o.days) ? o.days : DEFAULTS.days).map(Number).filter(d => d >= 0 && d <= 6))].sort();
    if (!validTime(o.time)) o.time = SUGGESTED.time;
    o.unit = o.unit === "lb" || o.unit === "kg" ? o.unit : "";
    return o;
  }
  function settings() { return normalise(readJSON(KEY)); }
  function save(s) { const o = normalise(s); writeJSON(KEY, o); return o; }
  function unitOf(s) { return s.unit || (ctx && ctx.defaultUnit && ctx.defaultUnit() === "lb" ? "lb" : "kg"); }

  // "93.5", "93,5", " 93.5 kg", "205lb". A unit typed with the number wins over the setting.
  function parseWeight(text, unit) {
    let u = unit === "lb" ? "lb" : "kg";
    const t = String(text == null ? "" : text).trim().toLowerCase().replace(/\s+/g, "");
    const m = /^(\d{1,3}(?:[.,]\d{1,2})?)(kg|kgs|lb|lbs)?$/.exec(t);
    if (!m) return { ok: false, error: "Type just the number, like 93.5" };
    if (m[2]) u = m[2].startsWith("lb") ? "lb" : "kg";
    const value = parseFloat(m[1].replace(",", "."));
    const [lo, hi] = LIMITS[u];
    if (!(value >= lo && value <= hi)) return { ok: false, error: `That's outside ${lo}–${hi} ${u}. Type it again` };
    const kg = Math.round((u === "lb" ? value * LB : value) * 10) / 10;
    return { ok: true, value, unit: u, kg };
  }

  // Next reminder strictly after `now`, in the phone's local time (mirrors WeighIn.next() in Kotlin).
  function nextFire(s, now) {
    s = normalise(s); if (!s.on || !s.days.length) return 0;
    const [h, mi] = s.time.split(":").map(Number);
    for (let i = 0; i <= 7; i++) {
      const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + i); d.setHours(h, mi, 0, 0);
      if (d.getTime() > now && s.days.includes(d.getDay())) return d.getTime();
    }
    return 0;
  }

  /* Replays native entries into the weight log. `state` maps id -> {s:"applied"|"reverted"|"skipped", prev, kg, at}.
   * io: {put(date, doc), remove(date)}. An entry the same number as one just before it (within 2 min) is a duplicate.
   * Returns {applied:[ids], reverted:[ids], changed:bool, done:[ids that need nothing more]}. */
  function applyEntries(entries, weights, state, io) {
    const out = { applied: [], reverted: [], changed: false, done: [] };
    const list = (entries || []).filter(e => e && e.id && e.date && e.kg > 0).sort((a, b) => (a.at || 0) - (b.at || 0));
    for (const e of list) {
      const st = state[e.id];
      if (!st) {
        if (e.undone) { state[e.id] = { s: "skipped", at: e.at }; out.done.push(e.id); continue; }
        const dup = list.find(o => o !== e && !o.undone && state[o.id] && state[o.id].s === "applied" && o.date === e.date && o.kg === e.kg && Math.abs((o.at || 0) - (e.at || 0)) < DUP_MS);
        if (dup) { state[e.id] = { s: "skipped", at: e.at }; out.done.push(e.id); continue; }
        const prev = weights[e.date] ? JSON.parse(JSON.stringify(weights[e.date])) : null;
        io.put(e.date, { date: e.date, kg: e.kg });
        state[e.id] = { s: "applied", prev, kg: e.kg, at: e.at };
        out.applied.push(e.id); out.changed = true;
      } else if (st.s === "applied" && e.undone) {
        const cur = weights[e.date];
        if (cur && cur.kg === st.kg) { if (st.prev && st.prev.kg) io.put(e.date, st.prev); else io.remove(e.date); out.changed = true; }
        st.s = "reverted"; out.reverted.push(e.id); out.done.push(e.id);
      } else if (st.s !== "applied") out.done.push(e.id);
    }
    return out;
  }

  // ---- native bridge (null-safe: no plugin on the web, in Claude or on iPhone) ----
  function plugin() {
    if (testPlugin) return testPlugin;
    try {
      if (!(window.AndroidShell && AndroidShell.isNative() && AndroidShell.platform() === "android")) return null;
      return (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.WeighIn) || null;
    } catch (e) { return null; }
  }
  const available = () => !!plugin();

  async function configure(s) {
    const p = plugin(); if (!p || !p.configure) return null;
    const [h, mi] = s.time.split(":").map(Number);
    try { return await p.configure({ on: s.on, days: s.days, hour: h, minute: mi, unit: unitOf(s) }); } catch (e) { return null; }
  }

  async function turnOn() {
    const p = plugin(); if (!p) return false;
    let granted = false;
    try { const r = await p.requestNotify(); granted = !!(r && r.granted); } catch (e) { granted = false; }
    if (!granted) { toast("Mizan can't show reminders until notifications are allowed for it in Android settings."); return false; }
    const s = save(Object.assign(settings(), { on: true }));
    await configure(s); lastLogged = null; onRender();
    toast(summary(s)); return true;
  }
  async function turnOff() {
    const s = save(Object.assign(settings(), { on: false }));
    await configure(s);   // on:false cancels the alarm and clears a showing reminder
    toast("Weigh-in reminders off. Nothing more is scheduled.");
  }

  function ampm(t) { let [h, m] = t.split(":").map(Number); const p = h >= 12 ? "p.m." : "a.m."; h = h % 12 || 12; return h + ":" + pad(m) + " " + p; }
  function dayText(days) {
    if (days.length === 7) return "Every day";
    const names = { 0: "Sun", 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat" };
    return DAY_LABELS.filter(([k]) => days.includes(+k)).map(([k]) => names[k]).join(", ") || "No days picked";
  }
  function summary(s) { return s.days.length ? `${dayText(s.days)} at ${ampm(s.time)}` : "Pick at least one day"; }

  // ---- replay queue ----
  async function sync() {
    const p = plugin(); if (!p || !p.take) return;
    try { const r = await p.take(); pending = (r && r.entries) || []; } catch (e) { pending = null; }
    onRender();
    // The reminder itself was tapped (not the Log weight reply): open the weight box on Today.
    if (p.takeOpen) { try { const o = await p.takeOpen(); if (o && o.open && ctx && ctx.openWeight) ctx.openWeight(); } catch (e) { } }
  }
  function onRender() {
    if (!ctx || busy) return;
    if (pending && pending.length && ctx.ready && ctx.ready()) {
      busy = true;
      try {
        const state = readJSON(STATE) || {};
        const weights = ctx.weights() || {};
        const r = applyEntries(pending, weights, state, {
          put: (date, doc) => ctx.put("weights", date, doc, { quiet: true }),
          remove: date => ctx.remove("weights", date)
        });
        // forget settled entries natively once they are older than the Undo window (10 min) or fully undone
        const now = Date.now(), forget = pending.filter(e => (state[e.id] && state[e.id].s !== "applied") || now - (e.at || 0) > 15 * 60 * 1000).map(e => e.id);
        for (const id of Object.keys(state)) if (now - (state[id].at || 0) > 30 * 864e5) delete state[id];
        writeJSON(STATE, state);
        pending = null;
        const p = plugin(); if (forget.length && p && p.forget) p.forget({ ids: forget }).catch(() => { });
        if (r.applied.length && ctx.toast) ctx.toast(r.applied.length === 1 ? "Weigh-in from the notification added" : r.applied.length + " weigh-ins from notifications added");
        else if (r.reverted.length && ctx.toast) ctx.toast("Undone weigh-in removed");
      } finally { busy = false; }
    }
    // Tell the phone today's weigh-in is in, so the reminder skips today (no double entry). Only when switched on.
    if (settings().on && ctx.today) {
      const t = ctx.today(), has = !!((ctx.weights() || {})[t]), key = has ? t : "";
      if (key !== lastLogged) { lastLogged = key; const p = plugin(); if (p && p.setLogged) p.setLogged({ date: key }).catch(() => { }); }
    }
  }

  function toast(m) { if (ctx && ctx.toast) ctx.toast(m); }

  // ---- Settings card ----
  const css = `.wir-days{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}.wir-days .chip{min-width:44px}
.wir-time{width:7.5em;text-align:center;font-variant-numeric:tabular-nums}`;

  function html() {
    const s = settings();
    const sw = `<button class="switch" role="switch" aria-checked="${s.on}" data-wir="toggle" aria-label="Weigh-in reminders"></button>`;
    const row = (t, sub, ctl) => `<div class="set-row"><span><span>${t}</span>${sub ? `<small>${sub}</small>` : ""}</span>${ctl}</div>`;
    if (!available()) return `<div class="card" id="wirCard"><h3>Weigh-in reminders</h3><p class="muted" style="font-size:.9rem">Off. A quick "Log your weight." notification you answer without opening Mizan. Works in the Mizan Android app.</p></div>`;
    if (!s.on) return `<div class="card" id="wirCard"><h3>Weigh-in reminders</h3><div class="set-list">
      ${row("Remind me", "Off. Turn on for a quick “Log your weight.” notification you answer without opening Mizan. Suggested: Monday and Thursday at 8:30 a.m.", sw)}
    </div></div>`;
    const u = unitOf(s), all = s.days.length === 7, sug = s.days.join() === SUGGESTED.days.join() && s.time === SUGGESTED.time;
    return `<div class="card" id="wirCard"><h3>Weigh-in reminders</h3><div class="set-list">
      ${row("Remind me", `On · ${summary(s)}`, sw)}
      ${row("Days", "", `<span class="wir-days" role="group" aria-label="Reminder days">${DAY_LABELS.map(([k, l]) => `<button type="button" class="chip" data-wir="day" data-k="${k}" aria-pressed="${s.days.includes(+k)}">${l}</button>`).join("")}</span>`)}
      ${row("Quick picks", "", `<span class="row" style="gap:6px;justify-content:flex-end"><button type="button" class="chip" data-wir="suggested" aria-pressed="${sug}">Mon + Thu 8:30</button><button type="button" class="chip" data-wir="daily" aria-pressed="${all}">Every day</button></span>`)}
      ${row("Time", "Your phone's local time", `<input type="time" class="wir-time" data-wir="time" value="${s.time}" aria-label="Reminder time">`)}
      ${row("Unit you type", "Saved to your weight log in kg", `<span class="seg" role="group"><button type="button" data-wir="unit" data-k="kg" aria-pressed="${u === "kg"}">kg</button><button type="button" data-wir="unit" data-k="lb" aria-pressed="${u === "lb"}">lb</button></span>`)}
    </div><p class="muted" style="font-size:.82rem;margin:8px 4px 0">Pull the notification down, tap <b>Log weight</b>, type the number and send; it saves without opening Mizan. Tapping the notification itself opens Mizan at the weight box. The number is never shown on the lock screen. If today's weigh-in is already logged, that day's reminder is skipped.</p></div>`;
  }

  async function handle(el) {
    const a = el.dataset.wir; let s = settings();
    if (a === "toggle") { if (s.on) await turnOff(); else await turnOn(); ctx && ctx.render && ctx.render(); return; }
    if (!s.on) return;
    if (a === "day") { const k = +el.dataset.k; s.days = s.days.includes(k) ? s.days.filter(d => d !== k) : s.days.concat(k); if (!s.days.length) { toast("Keep at least one day, or turn reminders off."); return; } }
    else if (a === "suggested") { s.days = SUGGESTED.days.slice(); s.time = SUGGESTED.time; }
    else if (a === "daily") s.days = [0, 1, 2, 3, 4, 5, 6];
    else if (a === "unit") s.unit = el.dataset.k;
    else if (a === "time") { if (!validTime(el.value)) return; s.time = el.value; }
    else return;
    s = save(s); await configure(s); ctx && ctx.render && ctx.render();
  }

  function bind(c) {
    ctx = c || ctx;
    if (bound || typeof document === "undefined") return; bound = true;
    document.addEventListener("click", e => { const el = e.target.closest && e.target.closest("[data-wir]"); if (el && el.dataset.wir !== "time") handle(el); });
    document.addEventListener("change", e => { const el = e.target.closest && e.target.closest('[data-wir="time"]'); if (el) handle(el); });
  }

  // Called once at start. Does nothing native while the feature is off, except draining a queue left from when it was on.
  function init(c) {
    bind(c);
    const p = plugin(); if (!p || !readJSON(KEY)) return;   // never switched on: no native calls at all
    const s = settings();
    if (s.on) configure(s);           // re-arms after an update or a force stop
    if (p.addListener) { try { p.addListener("changed", () => sync()); } catch (e) { } }
    if (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.App && Capacitor.Plugins.App.addListener) {
      try { Capacitor.Plugins.App.addListener("resume", () => sync()); } catch (e) { }
    }
    sync();
  }

  return { DEFAULTS, SUGGESTED, LIMITS, settings, save, parseWeight, nextFire, applyEntries, summary, html, css, bind, init, onRender, sync, handle, available,
    _setPlugin: p => { testPlugin = p; lastLogged = null; }, _reset: () => { ctx = null; pending = null; lastLogged = null; busy = false; } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = WeighInRemind;
