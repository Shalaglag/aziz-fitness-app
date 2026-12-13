/* Stock for your usual foods (FoodStock): "about 3 left, time to reorder" for packaged foods you buy in bulk
 * (Legendary Foods, ISO100 scoops, anything in the shell's Your usual list). Same idea as SuppDrinks stock.
 *
 *   FoodStock.status(days, items, stock, today) -> [{key, name, left, perDay, daysLeft, low}]  tracked items only
 *   FoodStock.save(stock, key, packs, days, name, today) -> new stock map (packs "" = stop tracking)
 *   FoodStock.lowText(list) -> warning line, FoodStock.html(list, items) -> the "Stock" card on Food › Quick
 *
 * stock = prefs/main.foodStock = {key: {n, since, used0}}: n packs left when saved on `since`, used0 = eaten rows of
 * that food already on that day (so they are not counted twice). Every later eaten row with the same name uses one.
 * Low = 2 or fewer left, or 7 or fewer days left at the last 14 days' pace. Plain JS, no network, never writes.
 */
const FoodStock = (() => {
  const pad = n => String(n).padStart(2, "0");
  const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); const x = new Date(y, m - 1, d + n); return x.getFullYear() + "-" + pad(x.getMonth() + 1) + "-" + pad(x.getDate()); };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = n => String(n || "").split(" (")[0].split(":")[0];
  const eatenOn = (days, d, name) => (((days || {})[d] || {}).food || []).filter(r => r && r.eaten && r.name === name).length;

  function status(days, items, stock, today) {
    const out = [];
    (items || []).forEach(it => {
      const st = (stock || {})[it.key]; if (!st || !(+st.n >= 0) || !/^\d{4}-\d{2}-\d{2}$/.test(st.since || "")) return;
      let used = -(+st.used0 || 0);
      for (let d = st.since, i = 0; d <= today && i < 800; d = addDays(d, 1), i++) used += eatenOn(days, d, it.name);
      let recent = 0; for (let i = 0; i < 14; i++) recent += eatenOn(days, addDays(today, -i), it.name);
      const left = Math.max(0, +st.n - Math.max(0, used)), perDay = recent / 14;
      const daysLeft = perDay > 0 ? Math.floor(left / perDay) : null;
      out.push({ key: it.key, name: short(it.name), left, perDay, daysLeft, low: left <= 2 || (daysLeft != null && daysLeft <= 7) });
    });
    return out;
  }

  function save(stock, key, packs, days, name, today) {
    const out = Object.assign({}, stock || {}), t = String(packs ?? "").trim();
    if (t === "") { delete out[key]; return out; }
    const n = Math.round(+t);
    if (!(n >= 0 && n <= 999)) return null;
    out[key] = { n, since: today, used0: eatenOn(days, today, name) };
    return out;
  }

  function lowText(list) {
    const low = (list || []).filter(x => x.low); if (!low.length) return "";
    return low.map(x => x.left === 0 ? x.name + ": none left" : x.name + ": " + x.left + " left" + (x.daysLeft != null ? " (~" + x.daysLeft + " days)" : "")).join(" · ") + ". Time to reorder.";
  }

  function html(list, items) {
    const by = {}; (list || []).forEach(x => { by[x.key] = x; });
    const rows = (items || []).map(it => { const x = by[it.key];
      return `<li class="fs-row${x && x.low ? " low" : ""}"><span><b>${esc(short(it.name).replace(/^Legendary /, ""))}</b><small>${x ? x.left + " left" + (x.daysLeft != null ? " · about " + x.daysLeft + " days" : "") : "Not tracked"}</small></span>
        <span class="fs-ctl"><input class="fs-in" inputmode="numeric" data-fs-in="${esc(it.key)}" value="${x ? x.left : ""}" placeholder="–" aria-label="${esc(short(it.name))} packs left"><button class="chip" data-act="fsSave" data-k="${esc(it.key)}">Save</button></span></li>`; }).join("");
    const warn = lowText(list);
    return `${warn ? `<p class="note fs-warn" role="status">${esc(warn)}</p>` : ""}<p class="muted" style="font-size:.85rem;margin:0 0 6px">Type how many packs you have. Each one you log uses one; empty = not tracked.</p><ul class="fs-list">${rows}</ul>`;
  }

  const css = `.fs-list{list-style:none;margin:0;padding:0}.fs-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:48px;border-bottom:1px solid var(--line)}
.fs-row:last-child{border-bottom:0}.fs-row small{display:block;color:var(--muted);font-size:.8rem}.fs-row.low small{color:var(--warn)}
.fs-ctl{display:flex;gap:6px;align-items:center}.fs-in{width:3.6em;border:1px solid var(--line);background:var(--sunk);color:var(--ink);border-radius:8px;padding:6px;font:inherit;text-align:center}`;
  return { status, save, lowText, html, css };
})();
if (typeof module !== "undefined" && module.exports) module.exports = FoodStock;
