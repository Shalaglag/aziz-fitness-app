/* Home screen widget bridge: today's calories left, protein and water on the Android home screen.
 *
 * The widget is native (android/HomeWidget.kt + res/layout/widget_today.xml). This module only hands it the
 * day's numbers through the `HomeWidget` plugin whenever they change, and offers an "Add to home screen"
 * button in Settings. Without the plugin (web copy, iPhone) everything is a no-op.
 *
 * API: numbers(input) (pure), push(input) → Promise<bool sent>, html(), init(ctx), handle(el), _setPlugin(fake).
 * input: {date, kcalEaten, kcalTarget, protein, proteinGoal, waterMl, waterGoalMl}. ctx: {toast, render, onAction(action), ready()}.
 * Widget buttons (Dec 13): "+ Water", "Log food", "Workout" open Mizan; takeAction() returns "add-water" | "log-food" |
 * "start-workout" once and ctx.onAction runs it (after ctx.ready(), so a cold start waits for the data).
 */
const HomeWidgetBridge = (() => {
  let fake, last = "", count = null, canPin = null, ctx = null;
  const plugin = () => fake !== undefined ? fake : (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.HomeWidget) || null;
  const int = (v, max) => Math.max(0, Math.min(max, Math.round(+v || 0)));

  /** Pure: whole, clamped numbers the native side can draw as they are. */
  function numbers(i) {
    i = i || {};
    return { date: /^\d{4}-\d{2}-\d{2}$/.test(i.date || "") ? i.date : "", kcalEaten: int(i.kcalEaten, 20000), kcalTarget: int(i.kcalTarget, 20000),
      protein: int(i.protein, 1000), proteinGoal: int(i.proteinGoal, 1000), waterMl: int(i.waterMl, 20000), waterGoalMl: int(i.waterGoalMl, 20000) };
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
      <p class="muted" style="font-size:.9rem">${on ? "On your home screen. It shows calories left, protein and water, and updates whenever you log something. Make it two rows tall for + Water, Log food and Workout buttons." : "Calories left, protein and water on your home screen, without opening Mizan."}</p>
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

  async function handle(el) {
    const p = plugin(); if (!p || el.dataset.hw !== "pin") return;
    try { const r = await p.requestPin(); if (!(r && r.asked) && ctx && ctx.toast) ctx.toast("Hold an empty spot on the home screen, tap Widgets, then Mizan."); } catch (e) { ctx && ctx.toast && ctx.toast("Hold an empty spot on the home screen, tap Widgets, then Mizan."); }
  }

  function init(c) {
    ctx = c;
    if (typeof document === "undefined" || !plugin()) return;
    document.addEventListener("click", e => { const el = e.target.closest && e.target.closest("[data-hw]"); if (el) handle(el); });
    const check = () => refreshStatus().then(() => { if (ctx && ctx.onStatus) ctx.onStatus(); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
    check();
    const p = plugin();
    if (p.addListener) { try { p.addListener("action", () => runAction()); } catch (e) {} }
    runAction();
  }

  return { ACTIONS, numbers, push, html, handle, init, refreshStatus, takeAction, runAction, _setPlugin: f => { fake = f; last = ""; count = null; canPin = null; } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = HomeWidgetBridge;
