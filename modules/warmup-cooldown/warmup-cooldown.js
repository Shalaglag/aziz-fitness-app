/* Warm-up and cool-down (WarmupCooldown): a short guided mobility routine for the muscles in today's workout.
 *
 *   WarmupCooldown.plan(parts, mode)   -> [{name, sec, cue}]  mode "warm" (~5 min, dynamic) | "cool" (~5 min, static stretches)
 *   WarmupCooldown.html(parts, state)  -> the Train-tab card: Warm-up / Cool-down switch, the list, Start with a live timer
 *   WarmupCooldown.handle(el, state)   -> new state for data-wc actions (mode, start, stop, skip)
 *   WarmupCooldown.tick(root, state)   -> updates the live line in place once a second (no full re-render)
 *
 * parts = the logger's body parts for today's exercises ("Chest", "Quads", ...). state = {mode, startedAt, skipMs}
 * kept by the shell in memory only. The timer is worked out from startedAt, so a re-render never loses it.
 * No sound of its own beyond an optional vibrate on each change. Plain JS, no network, never writes.
 */
const WarmupCooldown = (() => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const GENERAL = { warm: [["Easy cardio (bike, walk or jog in place)", 90, "Just warm, not tired."]], cool: [["Slow walk and deep breaths", 60, "Let the heart rate come down."]] };
  // [name, seconds, cue] per area; the area list maps the logger's body parts.
  const MOVES = {
    upper: { warm: [["Arm circles", 30, "Small to big, both directions."], ["Band pull-aparts or wall slides", 40, "Shoulder blades back and down."], ["Push-up to downward dog", 40, "Slow, reach the hips high."]],
             cool: [["Doorway chest stretch", 45, "Each side, elbow at shoulder height."], ["Cross-body shoulder stretch", 40, "Each arm, relax the neck."], ["Overhead triceps stretch", 40, "Each arm, elbow up."]] },
    back:  { warm: [["Cat-cow", 40, "Move one vertebra at a time."], ["Thoracic rotations (side-lying)", 40, "Each side, follow the hand with your eyes."], ["Scapular pull-ups or band rows", 30, "Light, squeeze the back."]],
             cool: [["Child's pose with side reach", 45, "Walk the hands left, then right."], ["Lat stretch on a bench or rack", 40, "Each side, hips back."]] },
    legs:  { warm: [["Leg swings, front and side", 40, "Each leg, hold something for balance."], ["Bodyweight squats", 40, "Full depth, slow."], ["Walking lunges with a reach", 40, "Tall chest."], ["Glute bridges", 30, "Squeeze at the top."]],
             cool: [["Standing quad stretch", 40, "Each leg, knees together."], ["Seated hamstring stretch", 45, "Hinge at the hips, flat back."], ["Pigeon or figure-4 stretch", 45, "Each side, breathe out into it."], ["Calf stretch on a wall", 30, "Each leg, heel down."]] },
    core:  { warm: [["Dead bugs", 30, "Lower back stays on the floor."]], cool: [["Cobra or sphinx stretch", 30, "Easy, hips on the floor."]] },
  };
  const AREA = { Chest: "upper", Shoulders: "upper", Triceps: "upper", Biceps: "upper", Forearms: "upper", Back: "back", Quads: "legs", Hamstrings: "legs", Glutes: "legs", Adductors: "legs", Calves: "legs", Core: "core" };

  function areas(parts) {
    const n = {}; (parts || []).forEach(p => { const a = AREA[p]; if (a) n[a] = (n[a] || 0) + 1; });
    const list = Object.keys(n).sort((a, b) => n[b] - n[a]);
    return list.length ? list : ["upper", "back", "legs"];
  }
  function plan(parts, mode) {
    mode = mode === "cool" ? "cool" : "warm";
    const out = GENERAL[mode].map(([name, sec, cue]) => ({ name, sec, cue }));
    const seen = new Set();
    areas(parts).forEach(a => MOVES[a][mode].forEach(([name, sec, cue]) => { if (!seen.has(name)) { seen.add(name); out.push({ name, sec, cue }); } }));
    // About 5 minutes: keep the most relevant moves.
    let total = 0; return out.filter(m => (total += m.sec) <= 330 || m === out[0]);
  }
  const fmt = s => Math.floor(s / 60) + ":" + String(Math.max(0, Math.round(s % 60))).padStart(2, "0");

  function where(list, state, now) {
    if (!state || !state.startedAt) return null;
    let t = (now - state.startedAt + (state.skipMs || 0)) / 1000;
    for (let i = 0; i < list.length; i++) { if (t < list[i].sec) return { i, left: list[i].sec - t }; t -= list[i].sec; }
    return { done: true };
  }

  function html(parts, state, now = Date.now()) {
    state = state || {}; const mode = state.mode === "cool" ? "cool" : "warm", list = plan(parts, mode);
    const pos = where(list, state, now), total = list.reduce((s, m) => s + m.sec, 0);
    const live = pos && !pos.done ? `<div class="wc-live" id="wcLive" role="timer" aria-live="polite"><b>${esc(list[pos.i].name)}</b><span class="num">${fmt(pos.left)}</span><small>${esc(list[pos.i].cue)}${list[pos.i + 1] ? " · Next: " + esc(list[pos.i + 1].name) : ""}</small></div>` : pos && pos.done ? `<p class="note">Done. ${mode === "warm" ? "Go lift." : "Nice work today."}</p>` : "";
    return `<div class="wc">
  <div class="wc-mode" role="group" aria-label="Routine">${[["warm", "Warm-up"], ["cool", "Cool-down"]].map(([k, l]) => `<button class="chip${mode === k ? " on" : ""}" data-wc="mode" data-m="${k}" aria-pressed="${mode === k}">${l}</button>`).join("")}<span class="muted">${fmt(total)} min</span></div>
  ${live}
  <ol class="wc-list">${list.map((m, i) => `<li class="${pos && !pos.done && pos.i === i ? "cur" : pos && !pos.done && i < pos.i ? "done" : ""}"><span>${esc(m.name)}<small>${esc(m.cue)}</small></span><span class="num">${m.sec} s</span></li>`).join("")}</ol>
  <div class="row">${pos && !pos.done ? `<button class="btn small" data-wc="skip">Next move</button><button class="btn ghost small" data-wc="stop">Stop</button>` : `<button class="btn small primary" data-wc="start">Start ${mode === "warm" ? "warm-up" : "cool-down"}</button>`}</div>
</div>`;
  }

  function handle(el, state, parts, now = Date.now()) {
    const s = Object.assign({ mode: "warm" }, state || {}), a = el.dataset.wc;
    if (a === "mode") return { mode: el.dataset.m === "cool" ? "cool" : "warm" };
    if (a === "start") return { mode: s.mode, startedAt: now, skipMs: 0 };
    if (a === "stop") return { mode: s.mode };
    if (a === "skip") { const list = plan(parts, s.mode), pos = where(list, s, now); if (!pos || pos.done) return s; return Object.assign({}, s, { skipMs: (s.skipMs || 0) + pos.left * 1000 }); }
    return s;
  }

  // Updates only the live line; returns "changed" when the move changed (the shell re-renders then), "done" at the end.
  let lastI = -1;
  function tick(root, state, parts, now = Date.now()) {
    if (!state || !state.startedAt) return null;
    const list = plan(parts, state.mode), pos = where(list, state, now);
    if (!pos || pos.done) { lastI = -1; return "done"; }
    if (pos.i !== lastI) { const first = lastI === -1; lastI = pos.i; if (!first) { try { navigator.vibrate && navigator.vibrate(120); } catch (e) {} return "changed"; } }
    const el = root && root.querySelector("#wcLive .num"); if (el) el.textContent = fmt(pos.left);
    return "tick";
  }

  const css = `.wc-mode{display:flex;gap:6px;align-items:center;margin-bottom:8px}.wc-mode .chip.on{border-color:var(--accent);font-weight:600}.wc-mode .muted{margin-left:auto;font-size:.85rem}
.wc-live{display:grid;grid-template-columns:1fr auto;gap:2px 10px;align-items:baseline;padding:10px 12px;border-radius:12px;background:var(--sunk);margin-bottom:8px}
.wc-live .num{font-size:1.6rem;font-weight:700}.wc-live small{grid-column:1/-1;color:var(--muted)}
.wc-list{margin:0 0 8px;padding-left:1.2em}.wc-list li{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--line)}
.wc-list li:last-child{border-bottom:0}.wc-list small{display:block;color:var(--muted);font-size:.8rem}.wc-list li.cur{font-weight:700}.wc-list li.done{color:var(--muted);text-decoration:line-through}`;
  return { plan, areas, html, handle, tick, css };
})();
if (typeof module !== "undefined" && module.exports) module.exports = WarmupCooldown;
