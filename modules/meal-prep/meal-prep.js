/* Meal prep planner (MealPrep): batch-cook a recipe once, spread its portions over the coming days as planned
 * (unticked) food, so the days fill themselves and the Grocery list sees the ingredients.
 *
 *   MealPrep.dates(start, portions, {skipFri, perDay}) -> ["YYYY-MM-DD", ...]  one entry per portion
 *   MealPrep.rows(recipe, per, {slot, uid, prepId})     -> one planned food row for one portion
 *   MealPrep.apply(days, recipe, per, form, uid)        -> {changed: {date: day}, count, last}  (nothing is eaten)
 *   MealPrep.html(recipes, form, {today, perServing})   -> the Food card
 *
 * per = Recipes.perServing(recipe) ({kcal, p, c, f, g}). Rows carry src {kind:"recipe", id:"recipe:<id>"} like a recipe
 * logged from search, plus prep:<id> so one batch can be removed again. Plain JS, no network, never writes itself.
 */
const MealPrep = (() => {
  const pad = n => String(n).padStart(2, "0");
  const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); const x = new Date(y, m - 1, d + n); return x.getFullYear() + "-" + pad(x.getMonth() + 1) + "-" + pad(x.getDate()); };
  const wday = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).getDay(); };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SLOTS = ["Breakfast", "Meal 1", "Snack", "Meal 2", "Extra"];

  function dates(start, portions, { skipFri = false, perDay = 1 } = {}) {
    const out = []; let d = start, guard = 0;
    while (out.length < portions && guard++ < 120) { if (!(skipFri && wday(d) === 5)) for (let k = 0; k < perDay && out.length < portions; k++) out.push(d); d = addDays(d, 1); }
    return out;
  }
  function rows(rc, per, { slot = "Meal 1", uid, prepId } = {}) {
    return { id: uid ? uid() : Math.random().toString(36).slice(2, 9), name: (rc.name || "Recipe") + " · 1 portion (meal prep)" + (per.g ? " · " + per.g + " g" : ""), slot,
      kcal: per.kcal || 0, p: per.p || 0, c: per.c || 0, f: per.f || 0, eaten: false, grams: per.g || undefined, src: { kind: "recipe", id: "recipe:" + rc.id }, prep: prepId };
  }
  function apply(days, rc, per, form, uid) {
    const portions = Math.max(1, Math.min(14, Math.round(+form.portions || 0)));
    const list = dates(form.start, portions, { skipFri: !!form.skipFri, perDay: +form.perDay === 2 ? 2 : 1 });
    const prepId = "p" + Date.now().toString(36), changed = {};
    list.forEach(d => {
      const day = changed[d] || Object.assign({ date: d, food: [] }, JSON.parse(JSON.stringify((days || {})[d] || {})));
      day.food = (day.food || []).concat([rows(rc, per, { slot: SLOTS.includes(form.slot) ? form.slot : "Meal 1", uid, prepId })]);
      changed[d] = day;
    });
    return { changed, count: list.length, first: list[0], last: list[list.length - 1], prepId };
  }

  function html(recipes, form, { today, perServing } = {}) {
    const list = Object.values(recipes || {}).filter(r => r && r.ingredients && r.ingredients.length).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    if (!list.length) return `<p class="muted" style="font-size:.9rem">Save a recipe first (Add food › Saved › New recipe). Then plan a batch of it here.</p>`;
    form = Object.assign({ id: list[0].id, portions: null, slot: "Meal 1", start: today ? addDays(today, 1) : "", skipFri: true, perDay: 1 }, form || {});
    const rc = list.find(r => r.id === form.id) || list[0], per = perServing ? perServing(rc) : null;
    const portions = form.portions || Math.max(1, Math.round(rc.servings || 4));
    const ds = dates(form.start, portions, { skipFri: form.skipFri, perDay: form.perDay });
    return `<div class="mp">
  <label class="mp-f">Recipe<select id="mpId">${list.map(r => `<option value="${esc(r.id)}" ${r.id === rc.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label>
  <div class="mp-grid"><label class="mp-f">Portions<input id="mpN" inputmode="numeric" value="${portions}"></label>
  <label class="mp-f">Meal<select id="mpSlot">${SLOTS.map(s => `<option ${s === form.slot ? "selected" : ""}>${s}</option>`).join("")}</select></label>
  <label class="mp-f">From<input id="mpStart" type="date" value="${esc(form.start)}"></label>
  <label class="mp-f">Per day<select id="mpPer"><option value="1" ${+form.perDay !== 2 ? "selected" : ""}>1</option><option value="2" ${+form.perDay === 2 ? "selected" : ""}>2</option></select></label></div>
  <label class="mp-chk"><input type="checkbox" id="mpFri" ${form.skipFri ? "checked" : ""}> Skip Fridays (free day)</label>
  ${per ? `<p class="muted" style="font-size:.85rem;margin:6px 0">Each portion: <b class="num">${per.kcal}</b> kcal · ${per.p} g protein${per.g ? " · " + per.g + " g" : ""}. ${ds.length ? "Fills " + esc(ds[0]) + (ds.length > 1 ? " to " + esc(ds[ds.length - 1]) : "") + "." : ""}</p>` : ""}
  <div class="row"><button class="btn small primary" data-act="mpGo">Plan ${portions} portion${portions === 1 ? "" : "s"}</button></div>
  <p class="muted" style="font-size:.82rem;margin:6px 0 0">They are added as planned, not eaten: tick each one on the day. The Grocery list picks up the ingredients.</p>
</div>`;
  }
  const css = `.mp-f{display:flex;flex-direction:column;gap:3px;font-size:.8rem;color:var(--muted)}.mp-f select,.mp-f input{font:inherit;color:var(--ink);background:var(--sunk);border:1px solid var(--line);border-radius:8px;padding:8px;min-height:40px}
.mp-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}.mp-chk{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:.9rem;min-height:36px}`;
  return { SLOTS, dates, rows, apply, html, css };
})();
if (typeof module !== "undefined" && module.exports) module.exports = MealPrep;
