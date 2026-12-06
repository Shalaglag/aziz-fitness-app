/* Weekly summary notification: one line once a week (default Saturday 9:00) with the week's change in
 * average weight, workouts done and days of food logged. Off by default; the switch is in Settings › Reminders.
 *
 * No native code of its own: it uses Capacitor's LocalNotifications (already in the app) to schedule ONE
 * notification for the next chosen day and time. The text is worked out from the app's own data and the
 * notification is re-scheduled (same id, so replaced) each time the app opens or its data changes, so the
 * line is as fresh as the last time Mizan was open. Tapping it opens Mizan on Progress.
 * The weight itself is never put in the notification (lock screen); only the week's change is.
 *
 * Settings per phone: localStorage "mizan-weekly-summary" = {on, day (0 = Sunday … 6), time "HH:MM"}.
 * API: settings(), save(s), build(docs, today), nextFire(s, now), html(), init(ctx), sync(), handle(el), _setPlugin(fake).
 * ctx: {docs, today, toast, render, openProgress}.
 */
const WeeklySummary = (() => {
  const KEY = "mizan-weekly-summary", NOTE_ID = 7201, CHANNEL = "weekly_summary_v1";
  const DEFAULTS = { on: false, day: 6, time: "09:00" };
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  let ctx = null, fake, lastKey = "", channelMade = false;

  const plugin = () => fake !== undefined ? fake : (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) || null;
  const native = () => fake !== undefined ? !!fake : !!(typeof window !== "undefined" && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const available = () => !!plugin() && native();
  const store = () => { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; } };

  function settings() {
    let o = {}; try { o = JSON.parse((store() && store().getItem(KEY)) || "{}") || {}; } catch (e) {}
    const day = Number.isInteger(o.day) && o.day >= 0 && o.day <= 6 ? o.day : DEFAULTS.day;
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(o.time || "") ? o.time : DEFAULTS.time;
    return { on: o.on === true, day, time };
  }
  function save(s) { try { store() && store().setItem(KEY, JSON.stringify(s)); } catch (e) {} return s; }

  const z = n => String(n).padStart(2, "0");
  const iso = d => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const addDays = (date, n) => { const d = new Date(date + "T12:00:00"); d.setDate(d.getDate() + n); return iso(d); };

  /** Next chosen weekday and time strictly after `now` (local time). */
  function nextFire(s, now = new Date()) {
    const [h, m] = s.time.split(":").map(Number);
    for (let i = 0; i <= 7; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h, m, 0, 0);
      if (d.getDay() === s.day && d > now) return d;
    }
    return null;
  }

  /** Pure: the last 7 days ending `today` against the 7 before. → {title, body, parts} */
  function build(docs, today) {
    docs = docs || {};
    const range = (end) => Array.from({ length: 7 }, (_, i) => addDays(end, -i));
    const cur = range(today), prev = range(addDays(today, -7));
    const avg = dates => { const v = dates.map(d => docs.weights && docs.weights[d] && +docs.weights[d].kg).filter(x => x > 0); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const a1 = avg(cur), a0 = avg(prev);
    const eaten = d => ((docs.days && docs.days[d] && docs.days[d].food) || []).filter(f => f && f.eaten);
    const logged = cur.filter(d => eaten(d).length);
    const kcal = logged.length ? Math.round(logged.reduce((s, d) => s + eaten(d).reduce((t, f) => t + (+f.kcal || 0), 0), 0) / logged.length) : null;
    const workouts = cur.filter(d => { const w = docs.workouts && docs.workouts[d]; return w && w.sets && Object.values(w.sets).some(a => Array.isArray(a) && a.length); }).length;
    const parts = [];
    if (a1 != null && a0 != null) { const diff = Math.round((a1 - a0) * 10) / 10; parts.push(diff === 0 ? "Weight steady this week" : `${diff < 0 ? "Down" : "Up"} ${Math.abs(diff).toFixed(1)} kg on last week's average`); }
    else if (a1 != null) parts.push("First week of weigh-ins logged");
    parts.push(`${workouts} workout${workouts === 1 ? "" : "s"}`);
    parts.push(`food logged ${logged.length} of 7 days${kcal ? `, about ${kcal.toLocaleString("en-US")} kcal a day` : ""}`);
    return { title: "Your week in Mizan", body: parts.join(" · ") + ". Tap for the full report.", workouts, loggedDays: logged.length, kcal, diff: a1 != null && a0 != null ? Math.round((a1 - a0) * 10) / 10 : null };
  }

  async function ensureChannel(ln) {
    if (channelMade || !ln.createChannel) return; channelMade = true;
    try { await ln.createChannel({ id: CHANNEL, name: "Weekly summary", description: "One line a week about your progress", importance: 3, visibility: 0 }); } catch (e) {}
  }
  async function cancel() { const ln = plugin(); if (!ln) return; try { await ln.cancel({ notifications: [{ id: NOTE_ID }] }); } catch (e) {} lastKey = ""; }

  /** Schedules (or replaces) the one pending notification. Never asks for permission by itself. */
  async function sync(force) {
    const s = settings(), ln = plugin();
    if (!s.on || !available() || !ctx) return false;
    const at = nextFire(s, new Date()); if (!at) return false;
    // The text describes the 7 days that end on the day it is shown.
    const msg = build(ctx.docs(), iso(at));
    const key = at.getTime() + "|" + msg.body;
    if (!force && key === lastKey) return true;
    try {
      const p = await ln.checkPermissions(); if (p && p.display !== "granted") return false;
      await ensureChannel(ln);
      await ln.schedule({ notifications: [{ id: NOTE_ID, title: msg.title, body: msg.body, channelId: CHANNEL, schedule: { at, allowWhileIdle: true }, extra: { mizan: "weekly-summary" } }] });
      lastKey = key; return true;
    } catch (e) { return false; }
  }

  async function turnOn() {
    const ln = plugin(); if (!available()) return false;
    try { let p = await ln.checkPermissions(); if (p.display !== "granted") p = await ln.requestPermissions(); if (p.display !== "granted") { ctx && ctx.toast && ctx.toast("Notifications are off for Mizan, so the weekly summary stays off."); return false; } } catch (e) { return false; }
    save(Object.assign(settings(), { on: true }));
    return sync(true);
  }
  async function turnOff() { save(Object.assign(settings(), { on: false })); await cancel(); }

  function html() {
    const s = settings();
    const row = (t, sub, ctl) => `<div class="set-row"><span><span>${t}</span>${sub ? `<small>${sub}</small>` : ""}</span>${ctl}</div>`;
    if (!available()) return `<div class="card" id="wsCard"><h3>Weekly summary</h3><p class="muted" style="font-size:.9rem">Off. One notification a week with your weight change, workouts and food logging. Works in the Mizan Android app.</p></div>`;
    const sw = `<button class="switch" role="switch" aria-checked="${s.on}" data-ws="toggle" aria-label="Weekly summary"></button>`;
    if (!s.on) return `<div class="card" id="wsCard"><h3>Weekly summary</h3><div class="set-list">${row("Send it", "Off. Turn on for one line a week: weight change, workouts done, days of food logged.", sw)}</div></div>`;
    return `<div class="card" id="wsCard"><h3>Weekly summary</h3><div class="set-list">
      ${row("Send it", `On · ${DAYS[s.day]}s at ${s.time}`, sw)}
      ${row("Day", "", `<select data-ws="day" aria-label="Summary day">${DAYS.map((d, i) => `<option value="${i}" ${i === s.day ? "selected" : ""}>${d}</option>`).join("")}</select>`)}
      ${row("Time", "Your phone's local time", `<input type="time" data-ws="time" value="${s.time}" aria-label="Summary time">`)}
    </div><p class="muted" style="font-size:.82rem;margin:8px 4px 0">It shows the change in your weekly average, never your weight itself. It is as fresh as the last time you opened Mizan.</p></div>`;
  }

  async function handle(el) {
    const a = el.dataset.ws, s = settings();
    if (a === "toggle") { if (s.on) await turnOff(); else await turnOn(); }
    else if (a === "day") { const d = +el.value; if (d >= 0 && d <= 6) { save(Object.assign(s, { day: d })); await sync(true); } }
    else if (a === "time") { if (/^([01]\d|2[0-3]):[0-5]\d$/.test(el.value)) { save(Object.assign(s, { time: el.value })); await sync(true); } }
    ctx && ctx.render && ctx.render();
  }

  function init(c) {
    ctx = c;
    if (typeof document === "undefined") return;
    document.addEventListener("click", e => { const el = e.target.closest && e.target.closest('[data-ws="toggle"]'); if (el) handle(el); });
    document.addEventListener("change", e => { const el = e.target.closest && e.target.closest('[data-ws="day"],[data-ws="time"]'); if (el) handle(el); });
    const ln = plugin();
    if (ln && ln.addListener) { try { ln.addListener("localNotificationActionPerformed", ev => { const n = ev && ev.notification; if (n && (n.id === NOTE_ID || (n.extra && n.extra.mizan === "weekly-summary")) && ctx.openProgress) ctx.openProgress(); }); } catch (e) {} }
    setTimeout(() => { sync(); }, 4000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") sync(); });
  }

  return { KEY, NOTE_ID, CHANNEL, settings, save, build, nextFire, sync, html, handle, init, _setPlugin: f => { fake = f; lastKey = ""; channelMade = false; }, _setCtx: c => { ctx = c; } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = WeeklySummary;
