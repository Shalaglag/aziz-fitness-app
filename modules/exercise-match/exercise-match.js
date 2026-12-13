/* ExerciseMatch (Dec 13 2026, Mizan exercise animation project): matching by worked muscles, for two things
 *  - similar(id)  swaps that work the same muscles, best first, one per kind of equipment (the 3D demo's full view
 *                 lists them as "Same muscles, other equipment", tap one to watch its demo)
 *  - warmup(ids)  a short warm-up matched to the day's muscles: easy cardio, then bodyweight / light moves that
 *                 have a 3D demo, then ramp-up sets of the first main lift
 * Data: window.EXERCISE_MATCH {app id: [primary[], secondary[], equipment kind, family]} from the project's exercise
 * research (tools/exercise-match/build_muscles.py). Plain JS, no network. Exposes window.ExerciseMatch.
 */
(function (root) {
  'use strict';
  const DATA = () => root.EXERCISE_MATCH || {};
  const row = id => DATA()[id] || null;
  // muscle vector: main muscle 2, helping muscle 1
  function vec(id) { const r = row(id); if (!r) return null; const v = {}; r[1].forEach(m => { v[m] = 1; }); r[0].forEach(m => { v[m] = 2; }); return v; }
  // 0..1 cosine match of the two exercises' muscle vectors (1 = same muscles, same emphasis)
  function score(a, b) {
    const x = vec(a), y = vec(b); if (!x || !y) return 0;
    let d = 0, nx = 0, ny = 0;
    for (const k in x) { d += x[k] * (y[k] || 0); nx += x[k] * x[k]; }
    for (const k in y) ny += y[k] * y[k];
    return nx && ny ? d / Math.sqrt(nx * ny) : 0;
  }
  const EQ_WORDS = ['barbell', 'dumbbell', 'cable', 'machine', 'smith', 'plate', 'loaded', 'ez', 'bar', 'kettlebell', 'bodyweight'];
  const isCardio = id => { const r = row(id); return !!r && r[2] === 'Cardio'; };
  // Hip hinges Aziz skips (deadlifts, RDLs, hip thrusts, back extensions...): ExerciseSwap's own rule when present
  const avoided = (id, name) => { const S = root.ExerciseSwap; return !!(S && S.isAvoided && (S.isAvoided(name || '') || S.isAvoided(id.replace(/-/g, ' ')))); };

  // Swaps for `id`: same muscles (match >= min), one per equipment kind, other equipment first, like-for-like movement
  // (same family) ahead of a different movement at the same match. opts: {limit 4, min 0.8, has(id) (only ids with a
  // demo), name(id) (for the avoid check)} -> [{id, match (0-100), equip, same: same family}]
  function similar(id, opts) {
    opts = opts || {};
    const me = row(id); if (!me) return [];
    const limit = opts.limit || 4, min = opts.min == null ? 0.8 : opts.min, has = opts.has || (() => true), name = opts.name || (() => '');
    // tie-break between equal matches: shares name words with this exercise (squat -> squat), then the plainer name
    const words = k => k.split('-').filter(w => !EQ_WORDS.includes(w)), mine = words(id);
    const near = k => { const w = words(k), shared = w.filter(x => mine.includes(x)).length; return 0.02 * shared - 0.005 * (w.length - shared); };
    const cand = Object.keys(DATA()).filter(k => k !== id && has(k) && isCardio(k) === isCardio(id) && !avoided(k, name(k)))
      .map(k => { const s = score(id, k), r = row(k), same = !!me[3] && r[3] === me[3]; return { id: k, s, equip: r[2], same, rank: s + (same ? 0.04 : 0) + near(k) }; })
      .filter(c => c.s >= min)
      .sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id));
    const out = [], kinds = new Set();
    for (const pass of [c => c.equip !== me[2], () => true]) {
      for (const c of cand) { if (out.length >= limit) break; if (kinds.has(c.equip) || out.includes(c) || !pass(c)) continue; kinds.add(c.equip); out.push(c); }
    }
    return out.map(c => ({ id: c.id, match: Math.round(c.s * 100), equip: c.equip, same: c.same }));
  }

  // ---------- Warm-up ----------
  const GROUP = {
    legs: ['quads_vasti', 'rectus_femoris', 'hamstrings', 'adductors', 'glute_max', 'glute_med', 'calves_gastrocnemius', 'calves_soleus', 'tibialis_anterior'],
    push: ['chest_upper', 'chest_mid', 'chest_lower', 'serratus_anterior', 'triceps_long', 'triceps_lateral'],
    shoulders: ['delt_front', 'delt_side', 'delt_rear', 'rotator_cuff'],
    pull: ['lats', 'teres_major', 'rhomboids', 'traps_mid', 'traps_lower', 'traps_upper', 'biceps_long', 'biceps_short', 'brachialis', 'brachioradialis'],
    core: ['abs_rectus', 'obliques', 'hip_flexors', 'erector_spinae']
  };
  const GROUP_NAME = { legs: 'legs', push: 'chest and triceps', shoulders: 'shoulders', pull: 'back and biceps', core: 'core' };
  // every id here has a reviewed 3D demo; no hip hinges (Aziz skips them), bodyweight or the lightest weight only
  const WARM = {
    cardio: { legs: 'stationary-bike', push: 'elliptical', shoulders: 'elliptical', pull: 'rowing-machine', core: 'elliptical' },
    prep: {
      legs: [['bodyweight-squat', '10 slow reps, a little deeper each time'], ['calf-raise-bodyweight', '12 reps']],
      push: [['incline-push-up', '10 easy reps'], ['push-up', '6 reps, stop well short of hard']],
      shoulders: [['rotator-cuff-external-rotation-cable', '12 light reps per arm'], ['lateral-raise-dumbbell', '12 reps with the lightest dumbbells']],
      pull: [['dead-hang', '2 × 20 s'], ['face-pull-cable', '15 light reps']],
      core: [['dead-bug', '6 per side'], ['bird-dog', '6 per side']]
    }
  };
  // share of the day's muscle work per group (main muscle 2, helping 1), biggest first
  function groups(ids) {
    const sum = {}; let tot = 0;
    (ids || []).forEach(id => { const v = vec(id); if (!v || isCardio(id)) return; for (const m in v) for (const g in GROUP) if (GROUP[g].includes(m)) { sum[g] = (sum[g] || 0) + v[m]; tot += v[m]; } });
    return Object.keys(sum).map(g => ({ g, share: sum[g] / tot })).sort((a, b) => b.share - a.share);
  }
  // -> null (nothing to match) or {groups: [names], minutes, cardio: {id, dose}, moves: [{id, dose, for}], ramp: first main lift id | null}
  // opts.has(id): only ids with a demo (missing ones are skipped); opts.weighted(id): the lift takes ramp-up sets
  function warmup(ids, opts) {
    opts = opts || {}; const has = opts.has || (() => true);
    const gs = groups(ids).filter((x, i) => i === 0 || x.share >= 0.2).slice(0, 2);
    if (!gs.length) return null;
    const top = gs[0].g, moves = [], take = (g, n) => { for (const [id, dose] of WARM.prep[g]) { if (n <= 0) break; if (has(id) && !moves.some(m => m.id === id)) { moves.push({ id, dose, for: GROUP_NAME[g] }); n--; } } };
    take(top, gs.length > 1 ? 2 : 3); if (gs[1]) take(gs[1].g, 1);
    const cid = WARM.cardio[top], cardio = has(cid) ? { id: cid, dose: '3–5 min easy, breathing a little harder by the end' } : null;
    const ramp = (ids || []).find(id => row(id) && !isCardio(id) && (opts.weighted ? opts.weighted(id) : true)) || null;
    return { groups: gs.map(x => GROUP_NAME[x.g]), minutes: (cardio ? 4 : 0) + moves.length + (ramp ? 3 : 0), cardio, moves, ramp };
  }

  // The workout's warm-up card (workout-logger calls this; it shows until the first set is ticked). A <details> that
  // starts closed; whether it is open survives the logger's re-renders. o: {anim (ExerciseAnim instance), name(id),
  // weighted(id)}
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let warmOpen = false, bound = false;
  function warmupHtml(ids, o) {
    o = o || {}; const an = o.anim, name = o.name || (id => id);
    const has = id => !!(an && an.has && an.has(id)) && !!(root.Exercise3D && root.Exercise3D.has && root.Exercise3D.has(id));
    const w = warmup(ids, { has, weighted: o.weighted }); if (!w) return '';
    if (!bound && typeof document !== 'undefined') {
      bound = true;
      document.addEventListener('toggle', ev => { if (ev.target && ev.target.classList && ev.target.classList.contains('wu')) warmOpen = ev.target.open; }, true);
      if (!document.getElementById('wu-style')) { const st = document.createElement('style'); st.id = 'wu-style'; st.textContent = css; document.head.appendChild(st); }
    }
    const steps = (w.cardio ? [w.cardio] : []).concat(w.moves), n = steps.length + (w.ramp ? 1 : 0);
    return '<details class="wu"' + (warmOpen ? ' open' : '') + '><summary><span class="wu-h">Warm-up · about ' + w.minutes + ' min</span><span class="wu-sub">Matched to today’s ' + esc(w.groups.join(', ')) + '</span></summary><ol class="wu-list">' +
      steps.map((x, i) => '<li><div class="wu-demo">' + (an.cardHtml(x.id, 'ea-mini', { tag: 'Warm-up ' + (i + 1) + ' of ' + n }) || '') + '</div><div class="wu-txt"><b>' + esc(name(x.id)) + '</b><span>' + esc(x.dose) + '</span>' + (x.for ? '<em>For your ' + esc(x.for) + '</em>' : '<em>Easy cardio to warm up</em>') + '</div></li>').join('') +
      (w.ramp ? '<li class="wu-ramp"><div class="wu-txt"><b>Ramp-up sets · ' + esc(name(w.ramp)) + '</b><span>2–3 lighter sets before your first working set: about 50%, 70% and 85% of the working weight, 3–5 reps each.</span><em>Exercise menu (•••) → Add warm-up sets puts them in for you.</em></div></li>' : '') +
      '</ol><p class="wu-note">Light and easy: this should leave you warm, not tired.</p></details>';
  }
  const css = [
    '.wu{margin:.5rem 0 .8rem;border:1px solid var(--line,#dde1e6);border-radius:var(--r,12px);background:var(--surface,#fff)}',
    '.wu summary{display:flex;flex-direction:column;gap:1px;padding:.6rem .75rem;cursor:pointer;list-style:none;min-height:44px;justify-content:center}',
    '.wu summary::-webkit-details-marker{display:none}.wu summary::after{content:"Show";position:absolute;right:1.6rem;font-size:.78rem;font-weight:600;color:var(--accent,#e8672f)}.wu[open] summary::after{content:"Hide"}',
    '.wu{position:relative}.wu-h{font-weight:700;font-size:.95rem}.wu-sub{font-size:.8rem;color:var(--muted,#6b7280);padding-right:3rem}',
    '.wu-list{list-style:none;margin:0;padding:0 .6rem .2rem}.wu-list li{display:flex;gap:10px;align-items:center;padding:.35rem 0;border-top:1px solid var(--line,#eceef1)}',
    '.wu-demo{flex:0 0 46%;min-width:0}.wu .ea-card.ea-mini{height:120px;margin:0}',
    '.wu-txt{display:flex;flex-direction:column;gap:2px;min-width:0;font-size:.85rem}.wu-txt b{font-size:.9rem;line-height:1.25}.wu-txt em{font-style:normal;font-size:.76rem;color:var(--muted,#6b7280)}',
    '.wu-ramp .wu-txt{padding:.2rem 0}.wu-note{margin:0;padding:.2rem .75rem .65rem;font-size:.78rem;color:var(--muted,#6b7280)}'
  ].join('\n');

  const api = { score, similar, groups, warmup, warmupHtml, css, data: DATA, GROUP, WARM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ExerciseMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
