/* Home screen widgets bridge (design A "Glass ring", Dec 13 2026): four Android widgets (nutrition 4x2,
 * compact 2x2, water 2x2, workout 4x2) drawn natively in android/HomeWidget.kt + res/layout/widget_*.xml.
 * This module only hands them the day's numbers through the `HomeWidget` plugin whenever they change, and offers
 * an "Add to home screen" button in Settings. Without the plugin (web copy, iPhone) everything is a no-op.
 *
 * API: numbers(input) (pure), workoutInfo(lbWorkouts, today, plannedToday) (pure), push(input) → Promise<bool sent>,
 * html(), init(ctx), handle(el), _setPlugin(fake).
 * input: {date, kcalEaten, kcalTarget, protein, proteinGoal, carbs, carbsGoal, fat, fatGoal, waterMl, waterGoalMl,
 *   dayLabel, training, wkToday, wkExercises, wkDoneToday, lastName, lastDate, lastMin, lastSets, week}.
 * ctx: {toast, render, onAction(action), onWater(entries), ready()}.
 * Widget water (Dec 13): the widget's + water adds 250 ml natively; takeWater() hands those entries ({date, ml, at})
 * to ctx.onWater once, at start, on resume and on the plugin's "water" event.
 * Widget buttons (Dec 13): "+ Water", "Log food", "Workout" open Mizan; takeAction() returns "add-water" | "log-food" |
 * "start-workout" once and ctx.onAction runs it (after ctx.ready(), so a cold start waits for the data).
 */
const HomeWidgetBridge = (() => {
  let fake, last = "", count = null, canPin = null, ctx = null;
  const plugin = () => fake !== undefined ? fake : (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.HomeWidget) || null;
  const int = (v, max) => Math.max(0, Math.min(max, Math.round(+v || 0)));
  const txt = v => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 28);

  /** Pure: whole, clamped numbers the native side can draw as they are. */
  function numbers(i) {
    i = i || {};
    const ymd = v => /^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : "";
    return { date: ymd(i.date), kcalEaten: int(i.kcalEaten, 20000), kcalTarget: int(i.kcalTarget, 20000),
      protein: int(i.protein, 1000), proteinGoal: int(i.proteinGoal, 1000), carbs: int(i.carbs, 2000), carbsGoal: int(i.carbsGoal, 2000),
      fat: int(i.fat, 1000), fatGoal: int(i.fatGoal, 1000), waterMl: int(i.waterMl, 20000), waterGoalMl: int(i.waterGoalMl, 20000),
      dayLabel: txt(i.dayLabel), training: !!i.training, wkToday: txt(i.wkToday), wkExercises: int(i.wkExercises, 99), wkDoneToday: !!i.wkDoneToday,
      lastName: txt(i.lastName), lastDate: ymd(i.lastDate), lastMin: int(i.lastMin, 999), lastSets: int(i.lastSets, 999),
      week: /^[012]{7}$/.test(i.week || "") ? i.week : "0000000" };
  }

  const isoDay = t => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  /** Pure: last finished workout and the 7 days ending today ("1" trained, "2" today still planned, "0" nothing). */
  function workoutInfo(lbWorkouts, today, plannedToday) {
    const all = Object.values(lbWorkouts || {}).filter(w => w && w.start > 0);
    const done = new Set(all.map(w => isoDay(w.start)));
    const t = new Date(today + "T12:00:00");
    let week = "";
    for (let k = 6; k >= 0; k--) { const d = isoDay(t.getTime() - k * 864e5); week += done.has(d) ? "1" : (k === 0 && plannedToday ? "2" : "0"); }
    const fin = all.filter(w => w.end > w.start).sort((a, b) => b.end - a.end)[0];
    const sets = fin ? (fin.exercises || []).reduce((n, e) => n + (e.sets || []).filter(s => s && s.done && s.t !== "w").length, 0) : 0;
    return { week, wkDoneToday: done.has(today), lastName: fin ? fin.name || "" : "", lastDate: fin ? isoDay(fin.start) : "",
      lastMin: fin ? Math.round((fin.end - fin.start) / 6e4) : 0, lastSets: sets };
  }

  /** Sends the numbers only when they differ from the last send. */
  async function push(input) {
    const p = plugin(); if (!p || !p.update) return false;
    const n = numbers(input); if (!n.date || !n.kcalTarget) return false;
    const key = JSON.stringify(n); if (key === last) return false;
    last = key;
    try { const r = await p.update(n); if (r && typeof r.count === "number") count = r.count; return true; } catch (e) { last = ""; return false; }
  }

  async function refreshStatus() {
    const p = plugin(); if (!p || !p.status) return;
    try { const r = await p.status(); count = r.count; canPin = !!r.canPin; } catch (e) {}
  }

  function html() {
    if (!plugin()) return "";
    const on = count > 0;
    return `<div class="card" id="hwCard"><h3>Home screen widget</h3>
      <p class="muted" style="font-size:.9rem">${on ? "On your home screen. It updates whenever you log something. More Mizan widgets (compact, water, workout) are under Widgets on the home screen." : "Calories, macros, water and today's workout on your home screen, without opening Mizan."}</p>
      ${on ? "" : `<div class="row">${canPin === false ? "" : `<button class="btn small" type="button" data-hw="pin">Add to home screen</button>`}</div>
      <p class="muted" style="font-size:.82rem;margin:8px 0 0">Or: hold an empty spot on the home screen → Widgets → Mizan.</p>`}</div>`;
  }

  const ACTIONS = ["add-water", "log-food", "start-workout"];
  async function takeAction() {
    const p = plugin(); if (!p || !p.takeAction) return null;
    try { const r = await p.takeAction(); return r && ACTIONS.includes(r.action) ? r.action : null; } catch (e) { return null; }
  }
  async function runAction() {
    const a = await takeAction(); if (!a || !ctx || !ctx.onAction) return null;
    let n = 0; const go = () => { if (!ctx.ready || ctx.ready() || n++ > 40) ctx.onAction(a); else setTimeout(go, 250); }; go();
    return a;
  }

  /** Pure: widget water entries made safe (a real date, 1..2000 ml each). */
  function waterEntries(list) {
    return (Array.isArray(list) ? list : []).filter(e => e && /^\d{4}-\d{2}-\d{2}$/.test(e.date || "") && +e.ml > 0)
      .map(e => ({ date: e.date, ml: Math.min(2000, Math.round(+e.ml)), at: +e.at || 0 }));
  }
  let waterBusy = false;
  async function takeWater() {
    const p = plugin(); if (!p || !p.takeWater || !ctx || !ctx.onWater || waterBusy) return [];
    if (ctx.ready && !ctx.ready()) { setTimeout(takeWater, 500); return []; }
    waterBusy = true;
    try { const r = await p.takeWater(); const list = waterEntries(r && r.entries); if (list.length) ctx.onWater(list); return list; }
    catch (e) { return []; } finally { waterBusy = false; }
  }

  async function handle(el) {
    const p = plugin(); if (!p || el.dataset.hw !== "pin") return;
    try { const r = await p.requestPin(); if (!(r && r.asked) && ctx && ctx.toast) ctx.toast("Hold an empty spot on the home screen, tap Widgets, then Mizan."); } catch (e) { ctx && ctx.toast && ctx.toast("Hold an empty spot on the home screen, tap Widgets, then Mizan."); }
  }

  function init(c) {
    ctx = c;
    if (typeof document === "undefined" || !plugin()) return;
    document.addEventListener("click", e => { const el = e.target.closest && e.target.closest("[data-hw]"); if (el) handle(el); });
    const check = () => refreshStatus().then(() => { if (ctx && ctx.onStatus) ctx.onStatus(); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { check(); takeWater(); } });
    check();
    const p = plugin();
    if (p.addListener) { try { p.addListener("action", () => runAction()); p.addListener("water", () => takeWater()); } catch (e) {} }
    runAction(); takeWater();
  }

  return { ACTIONS, numbers, workoutInfo, waterEntries, takeWater, push, html, handle, init, refreshStatus, takeAction, runAction, _setPlugin: f => { fake = f; last = ""; count = null; canPin = null; } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = HomeWidgetBridge;
