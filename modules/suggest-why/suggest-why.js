/* SuggestWhy: "Why this?" for the suggestions Mizan already makes.
 * Plain JS, no imports, no network, no AI. Global `SuggestWhy` (or CommonJS).
 *
 * It never decides anything. Each explainer takes the RESULT an existing module already computed
 * (EffortDeload.analyze, BudgetRecovery.plan, ProteinGap.suggest, PlanCheck.recheck,
 * BreakRamp.plan, DietBreak.build, RecoveryFatigue.fatigue) and lists the logged data and the rule
 * that produced it. Targets, rules and numbers stay in those modules.
 *
 * API
 *   SuggestWhy.css                                -> inject once (app tokens)
 *   SuggestWhy.block(x, {buttons})                -> <details class="sw">Why this?…</details> ("" for null)
 *        x = {key, because:[string], data:[[label, value]], rule:string}
 *   SuggestWhy.ignoreBtn(key, days, label)        -> button with data-sw-ignore / data-sw-days
 *   SuggestWhy.isIgnored(state, key, today)       -> true while today <= state[key]
 *   SuggestWhy.ignore(state, key, today, days)    -> new state {key: untilDate}, expired keys dropped
 *   SuggestWhy.handle(el, state, today)           -> new state for a click inside [data-sw-ignore], or null
 *   Explainers (null when there is nothing to explain):
 *     deload(res)                   EffortDeload.analyze result with res.nudge
 *     budget(plan, {floor})         BudgetRecovery.plan result with reason "recover"
 *     protein(res, {date, proteinMin, items})  ProteinGap.suggest result (status closable|partial|no-room)
 *     planCheck(R)                  PlanCheck.recheck result with status "ready"
 *     breakRamp(lifts, unit)        [{name, ...BreakRamp.plan()}] with ramp true
 *     dietBreak(build)              DietBreak.build result with .early
 *     recovery(warning)             one RecoveryFatigue.fatigue().warnings[] entry
 *
 * Ignore state lives at prefs/main.suggestIgnore = {key: "YYYY-MM-DD" (last ignored day)}. Keys carry
 * the evidence (dates, amounts), so new data makes a new key and the suggestion can come back.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SuggestWhy = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const add = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const day = d => isDate(d) ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : String(d || "");
  const span = (a, b) => day(a) + " – " + day(b);
  const n0 = v => v == null || !isFinite(v) ? "–" : Math.round(v).toLocaleString("en-US");
  const n1 = v => v == null || !isFinite(v) ? "–" : (Math.round(v * 10) / 10).toString();
  const sets = (ss, unit) => (ss || []).map(s => n1(s.w) + (s.r ? "×" + s.r : "")).join(", ") + (unit ? " " + unit : "");
  const pct = f => Math.round(f * 100) + "%";

  function block(x, opts) {
    if (!x) return "";
    const o = opts || {};
    const because = (x.because || []).map(t => "<li>" + esc(t) + "</li>").join("");
    const data = (x.data || []).map(([k, v]) => "<tr><th>" + esc(k) + "</th><td>" + esc(v) + "</td></tr>").join("");
    return '<details class="sw"' + (x.key ? ' data-sw-key="' + esc(x.key) + '"' : "") + '><summary>Why this?</summary><div class="sw-body">' +
      (because ? '<p class="sw-lead">Based on your logs</p><ul class="sw-list">' + because + "</ul>" : "") +
      (data ? '<table class="sw-data"><tbody>' + data + "</tbody></table>" : "") +
      (x.rule ? '<p class="sw-rule"><b>Rule:</b> ' + esc(x.rule) + "</p>" : "") +
      '<p class="sw-note">Nothing changes unless you choose. Ignoring never changes your targets.</p>' +
      (o.buttons ? '<div class="sw-row">' + o.buttons + "</div>" : "") + "</div></details>";
  }

  function ignoreBtn(key, days, label) {
    return '<button type="button" class="sw-btn ghost" data-sw-ignore="' + esc(key) + '" data-sw-days="' + (Math.max(1, +days || 1)) + '">' + esc(label || "Ignore") + "</button>";
  }
  function isIgnored(state, key, today) {
    const u = state && key ? state[key] : null;
    return isDate(u) && isDate(today) && today <= u;
  }
  function ignore(state, key, today, days) {
    const out = {};
    Object.entries(state || {}).forEach(([k, u]) => { if (isDate(u) && (!isDate(today) || u >= today)) out[k] = u; });
    if (key && isDate(today)) out[key] = add(today, Math.max(1, +days || 1) - 1);
    return out;
  }
  function handle(el, state, today) {
    const b = el && el.closest ? el.closest("[data-sw-ignore]") : null;
    if (!b || !b.dataset.swIgnore) return null;
    return ignore(state, b.dataset.swIgnore, today, +b.dataset.swDays || 1);
  }

  // ---- explainers ----
  function deload(res) {
    if (!res || !res.nudge || !Array.isArray(res.weeks)) return null;
    const because = res.weeks.map(w => span(w.from, w.to) + ": " + w.sessions + " workout" + (w.sessions === 1 ? "" : "s") + ", " + w.rated + " rated, average effort " + n1(w.avg) + "/10");
    const improved = res.lifts.filter(l => l.progressed).length;
    because.push(improved + " of " + res.lifts.length + " lifts beat their best from the 4 weeks before by more than 1%.");
    const data = res.lifts.map(l => [l.name, "est. 1RM " + n1(l.before) + " → " + n1(l.recent) + " kg (" + (l.change >= 0 ? "+" : "−") + n1(Math.abs(l.change) * 100) + "%)"]);
    return { key: "deload:" + res.today, because, data,
      rule: "Effort rose by 1+ point over 2 weeks (or sat at 8.5+ two weeks running) while fewer than a third of your lifts improved. Not shown within 21 days of a lighter week or 14 days after Not now." };
  }

  function budget(p, o) {
    o = o || {};
    if (!p || p.reason !== "recover" || !p.options) return null;
    const wk = (p.options.walk && p.options.walk.kcal) || [];
    const sp = p.options.spread;
    const because = [
      day(p.date) + ": " + n0(p.eaten) + " kcal from food ticked as eaten, against that day's target of " + n0(p.target) + ".",
      "That is " + n0(p.surplus) + " kcal over. Up to 100 over counts as on target.",
    ];
    if (sp && sp.days.length) because.push("Spread would take " + sp.days.map(d => day(d.date) + " −" + d.cut).join(", ") + " kcal" + (sp.letGo ? "; the last " + n0(sp.letGo) + " kcal is let go." : "."));
    return { key: "budget:" + p.date + ":" + p.surplus, because,
      rule: "The walk is suggested when you are up to " + n0(wk[1]) + " kcal over (a 30-min brisk walk burns about " + n0(wk[0]) + "–" + n0(wk[1]) + "); above that, spreading. Spreading takes at most 150 kcal a day from the next 3 non-Friday days" + (o.floor ? ", never below " + n0(o.floor) + " kcal" : "") + ", and anything past 450 kcal is let go." };
  }

  function protein(res, o) {
    o = o || {};
    if (!res || res.status === "met") return null;
    const t = res.totals || {};
    const because = [
      (o.items != null ? o.items + " food item" + (o.items === 1 ? "" : "s") + " on this day (eaten and planned): " : "This day's food (eaten and planned): ") + n1(t.p) + " g protein, " + n0(t.kcal) + " kcal.",
      "Your protein minimum is " + n0(o.proteinMin) + " g, so " + n1(res.proteinLeft) + " g is missing. " + (res.kcalLeft >= 0 ? n0(res.kcalLeft) + " kcal are left under " : "The day is already " + n0(-res.kcalLeft) + " kcal over ") + n0(res.kcalTarget) + ".",
    ];
    if (res.best) because.push("Picked: " + res.best.items.map(i => (i.servings > 1 ? i.servings + " × " : "") + i.name).join(" + ") + " (+" + n1(res.best.add.p) + " g, +" + n0(res.best.add.kcal) + " kcal).");
    if (res.skipped && res.skipped.length) because.push("Left out because you dislike them: " + res.skipped.join(", ") + ".");
    return { key: "protein:" + (o.date || "") + ":" + Math.round(res.proteinLeft), because,
      rule: res.status === "closable" ? "The smallest add in kcal that reaches your protein minimum without going over the day's calories."
        : res.status === "partial" ? "Nothing closes the gap inside the day's calories, so it shows the add that gets closest."
        : "No add fits in the calories left, so nothing is suggested. Calories stay as they are." };
  }

  function planCheck(R) {
    if (!R || R.status !== "ready" || !R.estimate || !R.window) return null;
    const W = R.window, E = R.estimate;
    const because = [
      span(W.from, W.to) + ": food logged on " + W.foodDays + " of " + W.days + " days, " + W.weighIns + " weigh-ins.",
      "Estimated maintenance " + n0(E.kcal) + " kcal (about " + n0(E.lo) + "–" + n0(E.hi) + ")" + (E.trendNow != null ? ", trend weight " + n1(E.trendNow) + " kg" : "") + (E.rateKgWk != null ? ", losing about " + n1(E.rateKgWk) + " kg a week" : "") + ".",
    ];
    if (R.proposed) because.push("Your plan's pace on that estimate is " + n0(R.proposed.kcal) + " kcal, vs " + n0(R.currentKcal) + " now (" + (R.delta >= 0 ? "+" : "−") + n0(Math.abs(R.delta)) + ").");
    return { key: "plancheck:" + W.to, because,
      rule: "Checked every 2 weeks once 65%+ of days have food logged and the estimate is within ±250 kcal. A change is offered only when it differs by 100+ kcal, and only applied if you tap it." };
  }

  function breakRamp(lifts, unit) {
    const L = (lifts || []).filter(l => l && l.ramp);
    if (!L.length) return null;
    const because = L.map(l => l.name + ": last done " + day(typeof l.base.date === "number" ? new Date(l.base.date).toISOString().slice(0, 10) : l.base.date) + " (" + l.gapDays + " days off) with " + sets(l.base.sets, unit) + ". Today " + pct(l.factor) + ": " + sets(l.sets, unit) + ", session " + l.stage + " of " + l.of + ".");
    return { key: "ramp:" + L.map(l => l.name + "@" + l.gapDays).join("|"), because,
      rule: "7+ days off a lift: about 90% then 95% of the pre-break weights (28+ days: 80%, 90%, 95%), rounded down to the equipment step. Reps stay the same." };
  }

  function dietBreak(b) {
    if (!b || !b.early) return null;
    const because = [
      "Week " + b.weekInBlock + " of this cutting block.",
      "Your weigh-ins over the last 14 days show " + n1(b.early.loss) + " kg lost; under " + n1(b.kgNow * 0.0025) + " kg (0.25% of " + n1(b.kgNow) + " kg) counts as a stall.",
      "Food over the same days averaged " + n0(b.early.avgKcal) + " kcal against " + n0(b.cutKcal) + ", so the stall is not from eating over.",
    ];
    return { key: "dietbreak:" + b.today, because,
      rule: "From week 8: under 0.25% of body weight lost in 2 weeks on 8+ logged days while eating on target suggests starting the maintenance break now." };
  }

  function recovery(w) {
    if (!w || !w.id) return null;
    return { key: "rf:" + w.id + ":" + (w.evidence || []).join("|").length, because: (w.evidence || []).slice(), rule: w.text };
  }

  const css = `
.sw{margin:8px 0 0;border-top:1px dashed var(--line);padding-top:6px}
.sw>summary{cursor:pointer;color:var(--accent);font-weight:600;font-size:.9rem;min-height:36px;display:flex;align-items:center;list-style:none}
.sw>summary::-webkit-details-marker{display:none}
.sw>summary::after{content:"▾";margin-left:6px;font-size:.8em}
.sw[open]>summary::after{content:"▴"}
.sw-body{font-size:.88rem}
.sw-lead{margin:2px 0 4px;color:var(--muted);font-size:.8rem;text-transform:uppercase;letter-spacing:.04em}
.sw-list{margin:0 0 8px;padding-left:18px}.sw-list li{margin:2px 0}
.sw-data{width:100%;border-collapse:collapse;margin:0 0 8px}.sw-data th,.sw-data td{text-align:left;padding:4px 0;border-top:1px solid var(--line);vertical-align:top;font-weight:400}
.sw-data th{padding-right:10px;color:var(--muted);width:40%}
.sw-rule{margin:0 0 6px;color:var(--muted)}
.sw-note{margin:0 0 8px;color:var(--muted);font-size:.8rem}
.sw-row{display:flex;gap:8px;flex-wrap:wrap}
.sw-btn{min-height:44px;padding:0 16px;border-radius:calc(var(--r,12px)*.6);border:1px solid var(--accent);background:var(--accent);color:var(--accent-ink);font-weight:600;cursor:pointer}
.sw-btn.ghost{background:transparent;color:var(--ink);border-color:var(--line)}
`;

  return { css, block, ignoreBtn, isIgnored, ignore, handle, deload, budget, protein, planCheck, breakRamp, dietBreak, recovery };
});
