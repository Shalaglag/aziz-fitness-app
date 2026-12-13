/* Daily nudges: opt-in reminders that only ring when something is missing.
 *
 *  - Meal nudge: Meal 1 / Meal 2 not logged (no eaten row in that slot) by its time. The notification has a
 *    "Same as yesterday" button that logs yesterday's eaten food for that slot in one tap.
 *  - Workout nudge: a training day (the shell's training time) with no workout started 90 min after it.
 *  - Supplement stock: one morning line when a supplement has 7 or fewer servings left (SuppDrinks stock).
 *  - Water pace (Dec 13 round 2): at the check time (default 15:00) if today's fluids are under half the goal.
 *  - Supplements (round 2): at each scheduled supplement time if not ticked yet, with Took it / Skip buttons.
 *  - Bedtime (round 2): 30 min before the bedtime that gives your sleep target before your wake-up time.
 *
 * No native code: Capacitor LocalNotifications. The next 3 days are scheduled ahead, and every time Mizan
 * opens, closes or its data changes the list is rebuilt, so a meal you logged cancels its own nudge.
 * If Mizan is not opened at all, the nudge rings (which is right: nothing was logged).
 * Settings per phone: localStorage "mizan-nudges" = {on, meals:{slot:"HH:MM"}, workout, stock}. Off by default.
 *
 * API: settings(), save(s), plan(docs, s, now, ctx) (pure), sync(force), html(), handle(el), init(ctx), _setPlugin(f).
 * ctx: {docs(), waterGoal(date) -> ml, waterNow(date) -> ml, suppPlan(date) -> [{key, name, dose, time, with, done}],
 *       suppAction(date, key, "took"|"skip") -> text, trainTime(date) -> "HH:MM"|null, workedOut(date) -> bool, lowStock() -> text, sameAsYesterday(date, slot) -> text,
 *       openFood(date, slot), openTrain(), toast, render}.
 */
const DailyNudges = (() => {
  const KEY = "mizan-nudges", BASE_ID = 7300, MAX = 40, CHANNEL = "daily_nudges_v1", ACTION_TYPE = "mizan_meal", SUPP_TYPE = "mizan_supp";
  const DEFAULTS = { on: false, meals: { "Meal 1": "15:00", "Meal 2": "21:30" }, workout: true, stock: true, water: true, waterAt: "15:00", supps: true, bed: false, wake: "07:00", sleepH: 8 };
  const SLOTS = ["Breakfast", "Meal 1", "Meal 2"];
  const isTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || "");
  let ctx = null, fake, lastKey = "", setup = false;

  const plugin = () => fake !== undefined ? fake : (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) || null;
  const native = () => fake !== undefined ? !!fake : !!(typeof window !== "undefined" && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const available = () => !!plugin() && native();
  const store = () => { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; } };

  function settings() {
    let o = {}; try { o = JSON.parse((store() && store().getItem(KEY)) || "{}") || {}; } catch (e) {}
    const meals = {};
    const src = o.meals && typeof o.meals === "object" ? o.meals : DEFAULTS.meals;
    SLOTS.forEach(k => { if (isTime(src[k])) meals[k] = src[k]; });
    const sleepH = +o.sleepH >= 5 && +o.sleepH <= 11 ? +o.sleepH : DEFAULTS.sleepH;
    return { on: o.on === true, meals, workout: o.workout !== false, stock: o.stock !== false, water: o.water !== false, waterAt: isTime(o.waterAt) ? o.waterAt : DEFAULTS.waterAt,
      supps: o.supps !== false, bed: o.bed === true, wake: isTime(o.wake) ? o.wake : DEFAULTS.wake, sleepH };
  }
  function save(s) { try { store() && store().setItem(KEY, JSON.stringify(s)); } catch (e) {} return s; }

  const z = n => String(n).padStart(2, "0");
  const iso = d => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const at = (date, hm, plusMin = 0) => { const [y, m, d] = date.split("-").map(Number), [h, mi] = hm.split(":").map(Number); return new Date(y, m - 1, d, h, mi + plusMin, 0, 0); };
  const hasSlot = (day, slot) => !!day && Array.isArray(day.food) && day.food.some(f => f && f.eaten && f.slot === slot);

  /** Pure: the notifications to have pending now. */
  function plan(docs, s, now, c) {
    docs = docs || {}; c = c || {};
    if (!s.on) return [];
    const out = [], today = iso(now);
    for (let i = 0; i < 3; i++) {
      const dd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i), date = iso(dd);
      const day = docs.days && docs.days[date];
      SLOTS.forEach(slot => {
        const t = s.meals[slot]; if (!t) return;
        const when = at(date, t); if (when <= now || hasSlot(day, slot)) return;
        out.push({ date, kind: "meal", slot, at: when, title: slot + " not logged yet", body: "Log it now, or tap Same as yesterday.", actionTypeId: ACTION_TYPE });
      });
      if (s.water && c.waterGoal) {
        const when = at(date, s.waterAt), goal = c.waterGoal(date), had = (c.waterNow && c.waterNow(date)) || 0;
        if (when > now && goal > 0 && had < goal / 2) out.push({ date, kind: "water", at: when, title: "Water: behind for today", body: `${(had / 1000).toFixed(1)} of ${(goal / 1000).toFixed(1)} L so far. A bottle now keeps the day on track.` });
      }
      if (s.supps && c.suppPlan) {
        c.suppPlan(date).forEach(x => {
          if (!x || !isTime(x.time) || x.done) return;
          const when = at(date, x.time); if (when <= now) return;
          out.push({ date, kind: "supp", key: x.key, at: when, title: x.name + (x.dose ? " · " + x.dose : ""), body: x.with ? "Time for it, " + x.with + "." : "Time for it.", actionTypeId: SUPP_TYPE });
        });
      }
      if (s.bed) {
        const [wh, wm] = s.wake.split(":").map(Number);
        const wakeAt = new Date(dd.getFullYear(), dd.getMonth(), dd.getDate() + 1, wh, wm, 0, 0);
        const bedAt = new Date(wakeAt.getTime() - s.sleepH * 3600e3), when = new Date(bedAt.getTime() - 30 * 60e3);
        const hm = d => z(d.getHours()) + ":" + z(d.getMinutes());
        if (when > now) out.push({ date, kind: "bed", at: when, title: "Bed by " + hm(bedAt), body: `That gives ${s.sleepH} h before ${s.wake}. Start winding down.` });
      }
      if (s.workout && c.trainTime) {
        const tt = c.trainTime(date);
        if (isTime(tt)) {
          const when = at(date, tt, 90);
          if (when > now && !(c.workedOut && c.workedOut(date))) out.push({ date, kind: "workout", at: when, title: "Training day", body: "No workout started yet. Open Mizan to start today's session." });
        }
      }
    }
    if (s.stock && c.lowStock) {
      const txt = c.lowStock();
      if (txt) { let when = at(today, "10:00"); if (when <= now) when = at(iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)), "10:00"); out.push({ date: iso(when), kind: "stock", at: when, title: "Supplements running low", body: txt }); }
    }
    return out.sort((a, b) => a.at - b.at).slice(0, MAX).map((n, k) => Object.assign(n, { id: BASE_ID + k }));
  }

  async function prepare(ln) {
    if (setup) return; setup = true;
    try { if (ln.createChannel) await ln.createChannel({ id: CHANNEL, name: "Nudges", description: "Meal, workout and supplement reminders when something is missing", importance: 4, visibility: 0 }); } catch (e) {}
    try { if (ln.registerActionTypes) await ln.registerActionTypes({ types: [{ id: ACTION_TYPE, actions: [{ id: "same", title: "Same as yesterday" }, { id: "open", title: "Log it" }] }, { id: SUPP_TYPE, actions: [{ id: "took", title: "Took it" }, { id: "skip", title: "Skip" }] }] }); } catch (e) {}
  }
  async function cancelAll() {
    const ln = plugin(); if (!ln) return;
    try { await ln.cancel({ notifications: Array.from({ length: MAX }, (_, k) => ({ id: BASE_ID + k })) }); } catch (e) {}
    lastKey = "";
  }

  async function sync(force) {
    const s = settings(), ln = plugin();
    if (!available() || !ctx) return false;
    if (!s.on) return false;
    const list = plan(ctx.docs(), s, new Date(), ctx);
    const key = list.map(n => n.id + "@" + n.at.getTime() + n.kind + (n.slot || n.key || "") + n.body).join("|");
    if (!force && key === lastKey) return true;
    try {
      const p = await ln.checkPermissions(); if (p && p.display !== "granted") return false;
      await prepare(ln);
      await cancelAll();
      if (list.length) await ln.schedule({ notifications: list.map(n => Object.assign({ id: n.id, title: n.title, body: n.body, channelId: CHANNEL, schedule: { at: n.at, allowWhileIdle: true }, extra: { mizan: "nudge", kind: n.kind, date: n.date, slot: n.slot || "", key: n.key || "" } }, n.actionTypeId ? { actionTypeId: n.actionTypeId } : {})) });
      lastKey = key; return true;
    } catch (e) { return false; }
  }

  async function turnOn() {
    const ln = plugin(); if (!available()) return false;
    try { let p = await ln.checkPermissions(); if (p.display !== "granted") p = await ln.requestPermissions(); if (p.display !== "granted") { ctx && ctx.toast && ctx.toast("Notifications are off for Mizan, so nudges stay off."); return false; } } catch (e) { return false; }
    save(Object.assign(settings(), { on: true }));
    return sync(true);
  }
  async function turnOff() { save(Object.assign(settings(), { on: false })); await cancelAll(); }

  function html() {
    const s = settings();
    const row = (t, sub, ctl) => `<div class="set-row"><span><span>${t}</span>${sub ? `<small>${sub}</small>` : ""}</span>${ctl}</div>`;
    const sw = (k, on, label) => `<button class="switch" role="switch" aria-checked="${on}" data-dn="${k}" aria-label="${label}"></button>`;
    const intro = "Only when something is missing: a meal not logged by its time, water behind, a supplement not ticked, a training day with no workout. Plus an optional bedtime reminder.";
    if (!available()) return `<div class="card" id="dnCard"><h3>Nudges</h3><p class="muted" style="font-size:.9rem">Off. ${intro} Works in the Mizan Android app.</p></div>`;
    if (!s.on) return `<div class="card" id="dnCard"><h3>Nudges</h3><div class="set-list">${row("Send nudges", "Off. " + intro, sw("toggle", false, "Nudges"))}</div></div>`;
    const mealRow = slot => row(slot, s.meals[slot] ? "Reminds you if nothing is logged by then" : "No reminder", `<span class="dn-time"><input type="time" data-dn="meal" data-slot="${slot}" value="${s.meals[slot] || ""}" aria-label="${slot} reminder time">${s.meals[slot] ? `<button class="chip" data-dn="mealoff" data-slot="${slot}" aria-label="No ${slot} reminder">✕</button>` : ""}</span>`);
    return `<div class="card" id="dnCard"><h3>Nudges</h3><div class="set-list">
      ${row("Send nudges", "On", sw("toggle", true, "Nudges"))}
      ${SLOTS.map(mealRow).join("")}
      ${row("Workout", "90 min after your training time if no workout is started", sw("workout", s.workout, "Workout nudge"))}
      ${row("Supplements running low", "10:00, when 7 or fewer servings are left", sw("stock", s.stock, "Supplement stock nudge"))}
      ${row("Water", "If you have under half your goal by the check time", `<span class="dn-time"><input type="time" data-dn="waterAt" value="${s.waterAt}" aria-label="Water check time">${sw("water", s.water, "Water nudge")}</span>`)}
      ${row("Supplements", "At each time in your supplement schedule, with Took it and Skip", sw("supps", s.supps, "Supplement reminders"))}
      ${row("Bedtime", s.bed ? `Wake ${s.wake}, ${s.sleepH} h sleep: reminder 30 min before bed` : "Off. Tells you when to go to bed for your sleep target", sw("bed", s.bed, "Bedtime reminder"))}
      ${s.bed ? row("Wake-up time", "", `<input type="time" data-dn="wake" value="${s.wake}" aria-label="Wake-up time">`) + row("Sleep target", "Hours", `<input type="number" min="5" max="11" step="0.5" data-dn="sleepH" value="${s.sleepH}" aria-label="Sleep target hours" style="width:4.5em">`) : ""}
    </div><p class="muted" style="font-size:.82rem;margin:8px 4px 0">A meal nudge has a <b>Same as yesterday</b> button that logs yesterday's food for that meal. Logging cancels the nudge the next time Mizan is open or closed.</p></div>`;
  }

  async function handle(el) {
    const a = el.dataset.dn, s = settings();
    if (a === "toggle") { if (s.on) await turnOff(); else await turnOn(); }
    else if (a === "workout" || a === "stock" || a === "water" || a === "supps" || a === "bed") { s[a] = !s[a]; save(s); await sync(true); }
    else if (a === "waterAt" || a === "wake") { if (isTime(el.value)) { s[a] = el.value; save(s); await sync(true); } }
    else if (a === "sleepH") { const v = +el.value; if (v >= 5 && v <= 11) { s.sleepH = v; save(s); await sync(true); } }
    else if (a === "meal") { if (isTime(el.value)) { s.meals[el.dataset.slot] = el.value; save(s); await sync(true); } }
    else if (a === "mealoff") { delete s.meals[el.dataset.slot]; save(s); await sync(true); }
    ctx && ctx.render && ctx.render();
  }

  function onAction(ev) {
    const n = ev && ev.notification, x = n && n.extra;
    if (!x || x.mizan !== "nudge" || !ctx) return false;
    if (x.kind === "meal" && ev.actionId === "same" && ctx.sameAsYesterday) { const msg = ctx.sameAsYesterday(x.date, x.slot); if (ctx.toast && msg) ctx.toast(msg); }
    else if (x.kind === "meal" && ctx.openFood) ctx.openFood(x.date, x.slot);
    else if (x.kind === "workout" && ctx.openTrain) ctx.openTrain();
    else if (x.kind === "supp" && (ev.actionId === "took" || ev.actionId === "skip") && ctx.suppAction) { const msg = ctx.suppAction(x.date, x.key, ev.actionId); if (ctx.toast && msg) ctx.toast(msg); }
    else if ((x.kind === "stock" || x.kind === "water" || x.kind === "supp") && ctx.openToday) ctx.openToday();
    setTimeout(() => sync(true), 500);
    return true;
  }

  function init(c) {
    ctx = c;
    if (typeof document === "undefined") return;
    document.addEventListener("click", e => { const el = e.target.closest && e.target.closest('[data-dn="toggle"],[data-dn="workout"],[data-dn="stock"],[data-dn="water"],[data-dn="supps"],[data-dn="bed"],[data-dn="mealoff"]'); if (el) handle(el); });
    document.addEventListener("change", e => { const el = e.target.closest && e.target.closest('[data-dn="meal"],[data-dn="waterAt"],[data-dn="wake"],[data-dn="sleepH"]'); if (el) handle(el); });
    const ln = plugin();
    if (ln && ln.addListener) { try { ln.addListener("localNotificationActionPerformed", onAction); } catch (e) {} }
    setTimeout(() => { sync(); }, 4500);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") sync(); });
  }

  return { KEY, BASE_ID, CHANNEL, SLOTS, settings, save, plan, sync, html, handle, onAction, init, _setPlugin: f => { fake = f; lastKey = ""; setup = false; }, _setCtx: c => { ctx = c; } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = DailyNudges;
