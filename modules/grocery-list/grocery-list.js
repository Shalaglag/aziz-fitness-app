/* Grocery list (GroceryList): what to buy for the food you planned ahead.
 *
 *   GroceryList.build(docs, {from, to})   -> {items:[{key, name, g, ml, servings, meals, text}], days, from, to}
 *   GroceryList.text(list, state)          -> plain text for sharing (unticked items first, own extras included)
 *   GroceryList.html(list, state, {span})  -> the Food-tab card
 *   GroceryList.apply(action, data, state) -> new state (tick / untick / add / remove extra / clear ticks / span)
 *
 * Source: planned (unticked) rows in days/{date}.food from `from` to `to`. A row logged from one of your
 * recipes is split into the recipe's ingredients, scaled by the row's calories against the recipe's total.
 * Same food on several days is summed by name (grams, ml, else servings). Nothing is guessed: a row with no
 * weight counts as servings. state = prefs/main.grocery = {span:3|7, ticked:{key:true}, extra:[name]}.
 * Plain JS, no imports or network. Never writes; the shell saves what apply returns.
 */
const GroceryList = (() => {
  const pad = n => String(n).padStart(2, "0");
  const num = v => (v === "" || v == null || isNaN(+v) ? null : +v);
  const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); const x = new Date(y, m - 1, d + n); return x.getFullYear() + "-" + pad(x.getMonth() + 1) + "-" + pad(x.getDate()); };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const baseName = n => String(n || "").split(" · ")[0].replace(/\s+/g, " ").trim();
  const keyOf = n => baseName(n).toLowerCase();
  const fmtQ = (n, u) => u === "g" && n >= 1000 ? (Math.round(n / 100) / 10) + " kg" : u === "ml" && n >= 1000 ? (Math.round(n / 100) / 10) + " L" : Math.round(n) + " " + u;

  function recipeFor(docs, row) {
    const id = row && row.src && row.src.kind === "recipe" && String(row.src.id || "").replace(/^recipe:/, "");
    const rc = id && docs.recipes && docs.recipes[id];
    return rc && Array.isArray(rc.ingredients) && rc.ingredients.length ? rc : null;
  }

  function build(docs, { from, to } = {}) {
    docs = docs || {};
    const map = new Map();
    const add = (name, q, mealKey) => {
      const key = keyOf(name); if (!key) return;
      const it = map.get(key) || { key, name: baseName(name), g: 0, ml: 0, servings: 0, meals: new Set() };
      if (q.g > 0) it.g += q.g; else if (q.ml > 0) it.ml += q.ml; else it.servings += q.servings > 0 ? q.servings : 1;
      it.meals.add(mealKey);
      map.set(key, it);
    };
    let days = 0;
    for (let d = from, i = 0; d && d <= to && i < 31; d = addDays(d, 1), i++) {
      const day = docs.days && docs.days[d]; if (!day || !Array.isArray(day.food)) continue;
      let any = false;
      day.food.forEach((row, ri) => {
        if (!row || row.eaten) return;
        any = true;
        const mk = d + ":" + (row.slot || ri);
        const rc = recipeFor(docs, row);
        if (rc) {
          const tot = rc.ingredients.reduce((s, x) => s + (num(x.nutrients && x.nutrients.kcal) || 0), 0);
          const share = tot > 0 && num(row.kcal) > 0 ? num(row.kcal) / tot : 1 / (num(rc.servings) || 1);
          rc.ingredients.forEach(x => { const q = x.qty || {}; add(x.name, { g: num(q.g) * share, ml: num(q.ml) * share, servings: num(q.servings) * share }, mk); });
        } else add(row.name, { g: num(row.grams), ml: num(row.ml), servings: 1 }, mk);
      });
      if (any) days++;
    }
    const items = [...map.values()].map(it => {
      const parts = [];
      if (it.g > 0) parts.push(fmtQ(it.g, "g"));
      if (it.ml > 0) parts.push(fmtQ(it.ml, "ml"));
      if (it.servings > 0) { const s = Math.round(it.servings * 10) / 10; parts.push(s + (s === 1 ? " serving" : " servings")); }
      return { key: it.key, name: it.name, g: Math.round(it.g), ml: Math.round(it.ml), servings: Math.round(it.servings * 10) / 10, meals: it.meals.size, text: parts.join(" + ") };
    }).sort((a, b) => a.name.localeCompare(b.name));
    return { items, days, from, to };
  }

  function text(list, state) {
    state = state || {}; const t = state.ticked || {};
    const all = list.items.map(i => ({ k: i.key, line: i.name + (i.text ? " — " + i.text : "") }))
      .concat((state.extra || []).map(n => ({ k: "x:" + keyOf(n), line: n })));
    const open = all.filter(x => !t[x.k]);
    return ["Shopping list" + (list.from ? " (" + list.from + " → " + list.to + ")" : "")].concat(open.map(x => "☐ " + x.line)).join("\n");
  }

  function html(list, state, { span = 7 } = {}) {
    state = state || {}; const t = state.ticked || {};
    const row = (k, label, sub, extra) => `<li class="gl-row${t[k] ? " done" : ""}"><label><input type="checkbox" data-gl="${t[k] ? "untick" : "tick"}" data-key="${esc(k)}" ${t[k] ? "checked" : ""}><span><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span></label>${extra ? `<button class="chip" data-gl="rmextra" data-key="${esc(k)}" aria-label="Remove ${esc(label)}">✕</button>` : ""}</li>`;
    const rows = list.items.map(i => row(i.key, i.name, i.text + (i.meals > 1 ? " · " + i.meals + " meals" : ""))).join("")
      + (state.extra || []).map(n => row("x:" + keyOf(n), n, "", true)).join("");
    const left = list.items.filter(i => !t[i.key]).length + (state.extra || []).filter(n => !t["x:" + keyOf(n)]).length;
    return `<div class="gl">
  <div class="gl-span" role="group" aria-label="How far ahead">${[3, 7].map(n => `<button class="chip${span === n ? " on" : ""}" data-gl="span" data-n="${n}" aria-pressed="${span === n}">Next ${n} days</button>`).join("")}</div>
  ${list.items.length ? "" : `<p class="muted gl-empty">Nothing planned yet. Go to a coming day (› at the top), add food with "Eaten now" off, or use "Copy to next day". Planned food lands here.</p>`}
  ${rows ? `<ul class="gl-list">${rows}</ul>` : ""}
  <div class="gl-add"><input id="glNew" class="gl-in" placeholder="Add something else (eggs, foil…)" aria-label="Add an item"><button class="btn small" data-gl="add">Add</button></div>
  <div class="row"><button class="btn small primary" data-gl="share" ${left ? "" : "disabled"}>Share list (${left})</button><button class="btn ghost small" data-gl="clear" ${Object.keys(t).length ? "" : "disabled"}>Untick all</button></div>
</div>`;
  }

  function apply(action, data, state) {
    data = data || {}; const s = Object.assign({ span: 7, ticked: {}, extra: [] }, state || {});
    s.ticked = Object.assign({}, s.ticked); s.extra = (s.extra || []).slice();
    switch (action) {
      case "tick": s.ticked[data.key] = true; return s;
      case "untick": delete s.ticked[data.key]; return s;
      case "clear": s.ticked = {}; return s;
      case "span": s.span = +data.n === 3 ? 3 : 7; return s;
      case "add": { const n = String(data.name || "").trim().slice(0, 60); if (!n || s.extra.some(x => keyOf(x) === keyOf(n))) return s; s.extra.push(n); return s; }
      case "rmextra": s.extra = s.extra.filter(x => "x:" + keyOf(x) !== data.key); delete s.ticked[data.key]; return s;
      default: return s;
    }
  }

  const css = `
.gl-span{display:flex;gap:6px;margin-bottom:8px}.gl-span .chip.on{border-color:var(--accent);font-weight:600}
.gl-list{list-style:none;margin:0 0 8px;padding:0}
.gl-row{display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid var(--line);min-height:44px}
.gl-row:last-child{border-bottom:0}.gl-row label{display:flex;align-items:center;gap:10px;flex:1;min-width:0;padding:6px 0}
.gl-row input{width:20px;height:20px;flex:none}.gl-row small{display:block;color:var(--muted);font-size:.8rem}
.gl-row.done b{text-decoration:line-through;color:var(--muted)}
.gl-add{display:flex;gap:6px;margin-bottom:8px}.gl-in{flex:1;min-width:0;border:1px solid var(--line);background:var(--sunk);color:var(--ink);border-radius:8px;padding:8px;font:inherit}
.gl-empty{font-size:.9rem}
`;
  return { build, text, html, apply, css, baseName };
})();
if (typeof module !== "undefined" && module.exports) module.exports = GroceryList;
