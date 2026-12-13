// Camera form check (test, Dec 13 2026): the phone camera follows your body with on-device pose detection (MediaPipe
// Pose Landmarker, bundled in app/vendor, no network) and compares each rep with the exercise's 3D demo: depth or range,
// torso lean, elbows, left/right balance and lowering speed. Nothing is recorded, saved or sent.
// Off until switched on in Settings > Workout > Camera form check. Data: exercises.json (templates + ids) and reference.json
// (demo angles per rep step, made by tools/form-check/make-reference.mjs from app/3d/rx).
(function (root) {
  'use strict';
  const DATA = () => root.FORM_CHECK || (typeof require !== 'undefined' ? require('./exercises.json') : { templates: {}, exercises: {} });
  const REF = () => root.FORM_CHECK_REF || (typeof require !== 'undefined' ? require('./reference.json') : { exercises: {} });
  const KEY = 'mizan.formCheck';
  const R2D = 180 / Math.PI;

  // ---------- geometry ----------
  // MediaPipe pose landmark index per joint (person's own left / right)
  const MP = { shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14, wristL: 15, wristR: 16, hipL: 23, hipR: 24, kneeL: 25, kneeR: 26, ankleL: 27, ankleR: 28 };
  const NAMES = Object.keys(MP);
  // joints(src, frame, aspect): named [x, y, z] points with y up.
  // frame 'image' (what the phone uses): MediaPipe image landmarks (0..1, y down) as a flat picture, x scaled by the video's
  //   width / height. Seen straight from the side, angles in the picture are the true bending angles, and the near side is
  //   sharp, so this beats the detector's guessed depth (measured on the demo body: tools/form-check/selftest.cjs).
  // frame 'world': MediaPipe world landmarks (metres, y down). frame 'yup': named points already y up (the demo body).
  function joints(src, frame, aspect) {
    const j = {}, vis = {};
    for (const n of NAMES) {
      if (frame === 'yup') { j[n] = src[n]; vis[n] = 1; continue; }
      const p = src[MP[n]]; if (!p) return null;
      j[n] = frame === 'world' ? [p.x, -p.y, -p.z] : [p.x * (aspect || 1), -p.y, 0]; vis[n] = p.visibility == null ? 1 : p.visibility;
    }
    j._vis = vis; return j;
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  function between(u, v) { const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2], l = Math.hypot(...u) * Math.hypot(...v); return l ? Math.acos(Math.max(-1, Math.min(1, d / l))) * R2D : 0; }
  const at = (a, b, c) => between(sub(a, b), sub(c, b));   // inner angle at b
  // angles(j): flexion in degrees (0 = straight) per side and averaged; shoulder = upper arm away from the torso line;
  // lean = torso from vertical; kneeDiff / elbowDiff = left-right difference.
  // With side ('L' | 'R'), knee / hip / elbow / shoulder / lean are that side's (the one nearest the camera).
  function angles(j, side) {
    const a = {};
    for (const s of ['L', 'R']) {
      a['knee' + s] = 180 - at(j['hip' + s], j['knee' + s], j['ankle' + s]);
      a['hip' + s] = 180 - at(j['shoulder' + s], j['hip' + s], j['knee' + s]);
      a['elbow' + s] = 180 - at(j['shoulder' + s], j['elbow' + s], j['wrist' + s]);
      a['shoulder' + s] = at(j['hip' + s], j['shoulder' + s], j['elbow' + s]);
    }
    for (const k of ['knee', 'hip', 'elbow', 'shoulder']) a[k] = side ? a[k + side] : (a[k + 'L'] + a[k + 'R']) / 2;
    a.lean = side ? between(sub(j['shoulder' + side], j['hip' + side]), [0, 1, 0]) : between(sub(mid(j.shoulderL, j.shoulderR), mid(j.hipL, j.hipR)), [0, 1, 0]);
    a.kneeDiff = Math.abs(a.kneeL - a.kneeR); a.elbowDiff = Math.abs(a.elbowL - a.elbowR);
    return a;
  }

  // ---------- the demo's rep ----------
  const has = id => !!(DATA().exercises[id] && REF().exercises[id]);
  function template(id) { const e = DATA().exercises[id]; return e ? DATA().templates[e.template] : null; }
  function demo(id) {
    const r = REF().exercises[id], tp = template(id); if (!r || !tp) return null;
    if (r._d) return r._d;
    // the demo as the detector reads it (tools/form-check/selftest.cjs --seen) when there is one, else its skeleton
    const tr = r.seen || r.track, n = tr.length, dv = tr.map(f => f[tp.drive]);
    let ip = 0; dv.forEach((v, i) => { if (v > dv[ip]) ip = i; });
    const lo = Math.min(...dv), hi = dv[ip], range = Math.max(1, hi - lo);
    // lowering time: the part of the rep (to or from the peak) under load, measured between 10% and 90% of the range
    const moving = i => (dv[i] - lo) / range;
    let a = ip, b = ip; if (tp.lowering === 'toPeak') { while (a > 0 && moving(a - 1) > 0.1) a--; while (moving(a) > 0.9 && a < ip) a++; b = ip; for (let i = a; i <= ip; i++) if (moving(i) >= 0.9) { b = i; break; } }
    else { b = ip; while (b < n - 1 && moving(b + 1) > 0.1) b++; a = ip; for (let i = ip; i <= b; i++) if (moving(i) <= 0.9) { a = i; break; } }
    const leans = tr.map(f => f.lean);
    return (r._d = { id, tp, tr, n, dv, ip, lo, hi, range, period: r.period, peak: tr[ip], lowerS: Math.max(0.1, (b - a) / n * r.period), leanRange: Math.max(...leans) - Math.min(...leans) });
  }
  // phase(d, drive, rising): the demo step that matches a drive angle, on the way to the peak (rising) or back
  function phase(D, v, rising) {
    let best = rising ? 0 : D.ip, bd = Infinity;
    const [i0, i1] = rising ? [0, D.ip] : [D.ip, D.n - 1];
    for (let i = i0; i <= i1; i++) { const e = Math.abs(D.dv[i] - v); if (e < bd) { bd = e; best = i; } }
    return best;
  }

  // ---------- a live session ----------
  // session(id, {frame}) -> { push(landmarks, tSeconds, aspect) -> frame info, reps, summary() }. Pure: no camera, no DOM.
  // The phone is side-on to you: every angle comes from the side nearest the camera (the better-seen one; it only
  // switches when the other side is clearly better seen, so it does not flicker).
  function session(id, opts) {
    const D = demo(id); if (!D) throw new Error('form check: no demo for ' + id);
    const tp = D.tp, tol = tp.tol, drive = tp.drive, o = opts || {};
    const S = { id, reps: [], state: 'rest', sm: null, cur: null, restLow: null, lastT: 0, lost: 0, side: 'L' };
    const limb = drive === 'knee' ? ['hip', 'knee', 'ankle', 'shoulder'] : ['shoulder', 'elbow', 'wrist', 'hip'];
    const norm = v => (v - D.lo) / D.range;
    function push(lms, t, aspect) {
      const j = lms && joints(lms, o.frame || 'image', aspect);
      if (j) { const sv = s => limb.reduce((m, n) => Math.min(m, j._vis[n + s]), 1), other = S.side === 'L' ? 'R' : 'L'; if (sv(other) > sv(S.side) + 0.1) S.side = other; }
      if (!j || limb.some(n => j._vis[n + S.side] < 0.5)) { S.lost++; return { seen: false, cue: drive === 'knee' ? 'Step back so your whole body is in view' : 'Step back so your head to your hips and both hands are in view' }; }
      S.lost = 0;
      const a = angles(j, S.side);
      const prev = S.sm, v = prev == null ? a[drive] : prev + 0.5 * (a[drive] - prev);   // light smoothing against jitter
      const rising = prev == null || v >= prev - 0.2;
      S.sm = v;
      const k = phase(D, v, rising), ref = D.tr[k], live = {};
      for (const m of tp.live) live[m] = { you: a[m], demo: ref[m], off: Math.abs(a[m] - ref[m]) > (tol[m] || 15) };
      const nv = norm(v);
      // rep: starts once the drive passes 30% of the demo's range, ends when it is back under 15%, or (a rep that never
      // fully returns) when it has come back at least 45% of the range from its peak and turns again
      if (S.state === 'rest') {
        S.restLow = S.restLow == null ? v : Math.min(S.restLow, v);
        if (nv > 0.3) { S.state = 'rep'; S.cur = { t0: S.lastLowT != null ? S.lastLowT : t, frames: [], restLow: S.restLow, peak: null }; }
        if (nv < 0.15) S.lastLowT = t;
      }
      if (S.state === 'rep') {
        const f = { t, v, a }; S.cur.frames.push(f);
        if (!S.cur.peak || v > S.cur.peak.v) { S.cur.peak = f; S.cur.low = null; }
        const c = S.cur;
        if (c.peak !== f && (!c.low || v < c.low.v)) c.low = f;
        const turned = c.low && c.peak.v - c.low.v >= 0.45 * D.range && v > c.low.v + 0.08 * D.range;
        if (nv < 0.15 || turned) {
          const end = nv < 0.15 ? f : c.low; c.frames = c.frames.slice(0, c.frames.indexOf(end) + 1); c.t1 = end.t;
          if (end.t - c.t0 >= Math.max(0.4, 0.15 * D.period)) S.reps.push(score(c));   // shorter is a detection blip, not a rep
          S.state = 'rest'; S.restLow = end.v; S.lastLowT = end.t; S.cur = null;
          if (turned && nv > 0.3) { S.state = 'rep'; S.cur = { t0: end.t, frames: [f], restLow: end.v, peak: f }; }
        }
      }
      S.lastT = t;
      const offs = tp.live.filter(m => live[m].off);
      return { seen: true, angles: a, side: S.side, phase: k / D.n, live, cue: offs.length ? cueFor(offs[0], live[offs[0]]) : '', reps: S.reps.length, joints: j };
    }
    function cueFor(m, l) {
      const more = l.you < l.demo;
      return { knee: more ? 'Bend your knees more' : 'Less knee bend here', hip: more ? 'Sit your hips back more' : 'Hips are bending more than the demo',
        lean: l.you > l.demo ? 'Chest up, you are leaning more than the demo' : 'Lean a little more, like the demo',
        elbow: more ? 'Bend your elbows more' : 'Straighten your elbows more', shoulder: l.you > l.demo ? 'Keep your elbows by your sides' : 'Arms closer to the demo' }[m] || '';
    }
    // one finished rep -> checks against the demo, each { key, ok, text, you, demo }, and a 0-100 score
    function score(rep) {
      const pk = rep.peak.a, fr = rep.frames, out = [];
      const add = (key, excess, allow, text, you, dm) => out.push({ key, ok: excess <= 0, part: Math.max(0, Math.min(1, 1 - excess / allow)), text: excess > 0 ? text : '', you: Math.round(you), demo: Math.round(dm) });
      const r = Math.round;
      if (drive === 'knee') {
        add('depth', D.hi - tol.knee - pk.knee, 25, `Go deeper: your knees bent ${r(pk.knee)}°, the demo bends ${r(D.hi)}°`, pk.knee, D.hi);
        add('lean', pk.lean - D.peak.lean - tol.lean, 20, `Chest up: you leaned ${r(pk.lean)}° at the bottom, the demo leans ${r(D.peak.lean)}°`, pk.lean, D.peak.lean);
        add('hips', D.peak.hip - tol.hip - pk.hip, 25, `Sit your hips back more: hips bent ${r(pk.hip)}°, the demo ${r(D.peak.hip)}°`, pk.hip, D.peak.hip);
      } else {
        add('top', D.hi - tol.elbow - pk.elbow, 25, `Curl higher: your elbows bent ${r(pk.elbow)}°, the demo ${r(D.hi)}°`, pk.elbow, D.hi);
        const low = Math.min(rep.restLow == null ? Infinity : rep.restLow, ...fr.map(f => f.a.elbow));
        add('bottom', low - (D.lo + tol.elbow), 25, `Straighten your arms fully at the bottom: ${r(low)}° bend left, the demo ${r(D.lo)}°`, low, D.lo);
        const sh = Math.max(...fr.map(f => f.a.shoulder));
        add('elbows', sh - D.peak.shoulder - tol.shoulder, 20, `Keep your elbows by your sides: your upper arms swung ${r(sh)}° forward, the demo ${r(D.peak.shoulder)}°`, sh, D.peak.shoulder);
        const lr = Math.max(...fr.map(f => f.a.lean)) - Math.min(...fr.map(f => f.a.lean));
        add('swing', lr - D.leanRange - tol.lean, 15, `No swinging: your body rocked ${r(lr)}°`, lr, D.leanRange);
      }
      // lowering speed: to the peak (squat) or back from it (curl), between 10% and 90% of the user's own range
      const ys = fr.map(f => f.v), pkI = fr.indexOf(rep.peak), lo = Math.min(...ys), rg = Math.max(1, rep.peak.v - lo);
      const part = tp.lowering === 'toPeak' ? fr.slice(0, pkI + 1) : fr.slice(pkI);
      const inBand = part.filter(f => (f.v - lo) / rg > 0.1 && (f.v - lo) / rg < 0.9);
      const lowerS = inBand.length > 1 ? inBand[inBand.length - 1].t - inBand[0].t : 0;
      add('tempo', D.lowerS * 0.5 - lowerS, D.lowerS * 0.4, `Slow down the lowering: ${lowerS.toFixed(1)} s, the demo takes ${D.lowerS.toFixed(1)} s`, lowerS * 10, D.lowerS * 10);
      const sc = Math.round(100 * out.reduce((s, c) => s + c.part, 0) / out.length);
      return { n: 0, t0: rep.t0, t1: rep.t1, score: sc, checks: out, fixes: out.filter(c => !c.ok).map(c => c.text) };
    }
    function summary() {
      const reps = S.reps.map((r, i) => Object.assign(r, { n: i + 1 }));
      if (!reps.length) return { reps: 0, score: null, top: [] };
      const cnt = {}; reps.forEach(r => r.checks.forEach(c => { if (!c.ok) cnt[c.key] = (cnt[c.key] || 0) + 1; }));
      const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([k, c]) => ({ key: k, reps: c, text: reps.slice().reverse().find(r => r.checks.some(x => x.key === k && !x.ok)).checks.find(x => x.key === k).text }));
      return { reps: reps.length, score: Math.round(reps.reduce((s, r) => s + r.score, 0) / reps.length), top };
    }
    return { push, summary, get reps() { return S.reps; }, demo: D };
  }

  // ---------- switch ----------
  const store = () => { try { return root.localStorage || null; } catch (e) { return null; } };
  const enabled = () => { const s = store(); return !!(s && s.getItem(KEY) === '1'); };
  function setEnabled(on) { const s = store(); if (s) { if (on) s.setItem(KEY, '1'); else s.removeItem(KEY); } }
  const offer = id => enabled() && has(id);

  const ids = () => Object.keys(DATA().exercises).filter(has);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const nameOf = id => (root.ExerciseAnim && root.ExerciseAnim.defs && root.ExerciseAnim.defs[id] && root.ExerciseAnim.defs[id].name) || id;

  // Settings > Workout > Camera form check: the switch and what it does
  function settingsHtml() {
    const on = enabled();
    return '<div class="card"><h3>Camera form check</h3><div class="set-list"><div class="set-row"><span><span>Check my form with the camera (test)</span>' +
      '<small>Adds a 📷 button to the 3D demo of: ' + esc(ids().map(nameOf).join(', ')) + '.</small></span>' +
      '<button class="switch" role="switch" aria-checked="' + on + '" data-fc-toggle aria-label="Camera form check"></button></div></div>' +
      '<p class="muted" style="font-size:.85rem">The camera follows your joints and compares each rep with the 3D demo: depth or range, torso lean, elbows, left and right, and lowering speed. ' +
      'It all runs on this phone. Nothing is recorded, saved or sent. This is a test, so the advice can be wrong: check it against how the rep felt.</p></div>';
  }

  // ---------- camera screen (browser only) ----------
  const base = () => (root.EXERCISE_3D && root.EXERCISE_3D.base) || './';
  let pose = null;
  // MediaPipe Pose Landmarker from app/vendor (wasm + model in the app; the GPU path, or the CPU if the GPU fails)
  function loadPose() {
    if (pose) return pose;
    const b = base() + 'vendor/mediapipe-1.4.0/';
    pose = (async () => {
      const V = await import(b + 'vision_bundle.mjs');
      const files = await V.FilesetResolver.forVisionTasks(b + 'wasm');
      const make = delegate => V.PoseLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: b + 'pose_landmarker_full.task', delegate }, runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
      let lm; try { lm = await make('GPU'); } catch (e) { lm = await make('CPU'); }
      return lm;
    })();
    pose.catch(() => { pose = null; });
    return pose;
  }
  const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
  // which drawn bones turn red when a live angle is off the demo
  const MARK = { knee: [[23, 25], [25, 27], [24, 26], [26, 28]], hip: [[11, 23], [12, 24], [23, 25], [24, 26]], lean: [[11, 23], [12, 24], [11, 12]], elbow: [[11, 13], [13, 15], [12, 14], [14, 16]], shoulder: [[11, 13], [12, 14]] };
  const CSS = '.fc-sheet{position:fixed;inset:0;z-index:9000;background:#0d0f12;color:#f2f4f6;display:flex;flex-direction:column;font:15px/1.35 system-ui,sans-serif;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}' +
    '.fc-top{display:flex;align-items:center;gap:8px;padding:10px 12px}.fc-top b{flex:1;font-size:1.05rem}.fc-badge{font-size:.72rem;background:#f0a030;color:#111;border-radius:6px;padding:2px 6px}' +
    '.fc-sheet button,.fc-sheet .fc-file{background:#23272e;color:#f2f4f6;border:0;border-radius:10px;padding:10px 12px;font:inherit;cursor:pointer}.fc-x{width:40px;height:40px;padding:0!important}' +
    '.fc-stage{position:relative;flex:1;min-height:0;background:#000}.fc-stage video,.fc-stage .fc-pose{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}.fc-mirror{transform:scaleX(-1)}' +
    '.fc-demo{position:absolute;top:8px;right:8px;width:34%;aspect-ratio:3/4;background:rgba(255,255,255,.1);border-radius:12px}.fc-demo-l{position:absolute;top:10px;right:14px;font-size:.7rem;opacity:.75}' +
    '.fc-msg{position:absolute;left:12px;right:12px;bottom:12px;text-align:center;font-weight:600;text-shadow:0 1px 3px #000}' +
    '.fc-bar{display:flex;gap:12px;align-items:center;padding:10px 12px}.fc-reps{text-align:center;min-width:56px}.fc-reps b{display:block;font-size:1.8rem;line-height:1}.fc-reps small{opacity:.7}' +
    '.fc-cue{flex:1;font-weight:600;min-height:2.6em}.fc-last{padding:0 12px;font-size:.9rem;max-height:28vh;overflow:auto}.fc-last ul{margin:4px 0 0;padding-left:18px}.fc-ok{color:#5cc98a}.fc-bad{color:#ff8a7e}' +
    '.fc-ctl{display:flex;gap:8px;padding:10px 12px;flex-wrap:wrap}.fc-ctl>*{flex:1;text-align:center}.fc-note{font-size:.75rem;opacity:.65;margin:0 12px 10px}';
  let cur = null;
  function open(id) {
    if (!has(id) || cur || !root.document) return;
    const doc = root.document, D = demo(id), tp = D.tp;
    if (!doc.getElementById('fc-style')) { const s = doc.createElement('style'); s.id = 'fc-style'; s.textContent = CSS; doc.head.appendChild(s); }
    const el = doc.createElement('div');
    el.className = 'fc-sheet'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Form check: ' + nameOf(id));
    el.innerHTML = '<div class="fc-top"><b>' + esc(nameOf(id)) + '</b><span class="fc-badge">Test</span><button type="button" class="fc-x" data-close aria-label="Close">✕</button></div>' +
      '<div class="fc-stage"><video playsinline muted></video><canvas class="fc-pose"></canvas><canvas class="fc-demo" role="img" aria-label="The demo at your position"></canvas><span class="fc-demo-l">Demo</span><div class="fc-msg">Loading the pose detector…</div></div>' +
      '<div class="fc-bar"><div class="fc-reps"><b>0</b><small>reps</small></div><div class="fc-cue" aria-live="polite"></div></div><div class="fc-last"></div>' +
      '<div class="fc-ctl"><button type="button" data-fc="flip">Switch camera</button><label class="fc-file">Use a video<input type="file" accept="video/*" hidden></label><button type="button" data-fc="done">Finish</button></div>' +
      '<p class="fc-note">' + esc(tp.setup) + ' The picture stays on this phone: nothing is recorded, saved or sent.</p>';
    doc.body.appendChild(el);
    const $ = s => el.querySelector(s), video = $('video'), pc = $('.fc-pose'), dc = $('.fc-demo'), msg = $('.fc-msg');
    const st = cur = { id, el, video, ses: session(id), facing: 'user', stream: null, url: null, raf: 0, lastTs: -1, src: 'camera', shown: 0, done: false, free: 0, lastNow: 0 };
    st.offBack = root.AndroidShell && root.AndroidShell.onBack ? root.AndroidShell.onBack(() => { close(); return true; }) : null;
    el.addEventListener('click', ev => {
      const t = ev.target.closest('[data-close],[data-fc]'); if (!t) return;
      if (t.hasAttribute('data-close')) return close();
      if (t.dataset.fc === 'flip') { st.facing = st.facing === 'user' ? 'environment' : 'user'; startCamera(); }
      if (t.dataset.fc === 'done') finish();
    });
    $('input[type=file]').addEventListener('change', ev => { const f = ev.target.files && ev.target.files[0]; if (f) startFile(f); });
    const reset = () => { st.ses = session(id); st.shown = 0; st.done = false; $('.fc-reps b').textContent = '0'; $('.fc-last').innerHTML = ''; };
    function stopSrc() { if (st.stream) st.stream.getTracks().forEach(t => t.stop()); st.stream = null; if (st.url) URL.revokeObjectURL(st.url); st.url = null; video.removeAttribute('src'); video.srcObject = null; }
    async function startCamera() {
      stopSrc(); reset(); st.src = 'camera';
      try {
        st.stream = await root.navigator.mediaDevices.getUserMedia({ video: { facingMode: st.facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (cur !== st) return stopSrc();
        video.srcObject = st.stream; video.loop = false; await video.play();
        [video, pc].forEach(n => n.classList.toggle('fc-mirror', st.facing === 'user'));
      } catch (e) { msg.textContent = 'The camera is not available (' + (e && e.name || 'error') + '). Allow the camera for Mizan, or use a video.'; }
    }
    function startFile(f) {
      stopSrc(); reset(); st.src = 'file'; st.url = URL.createObjectURL(f);
      [video, pc].forEach(n => n.classList.remove('fc-mirror'));
      video.src = st.url; video.loop = false; video.play().catch(() => { });
    }
    st.stop = stopSrc;
    loadPose().then(lm => { if (cur !== st) return; st.lm = lm; msg.textContent = ''; startCamera(); st.raf = root.requestAnimationFrame(tick); })
      .catch(e => { msg.textContent = 'The pose detector could not start on this phone (' + (e && e.message || e) + ').'; });
    if (root.Exercise3D && root.Exercise3D.has(id) && root.Exercise3D.status() === 'idle') root.Exercise3D.load().catch(() => { });
    function tick(now) {
      if (cur !== st) return;
      st.raf = root.requestAnimationFrame(tick);
      const dt = st.lastNow ? Math.min(0.1, (now - st.lastNow) / 1000) : 0; st.lastNow = now;
      if (st.done || video.readyState < 2 || video.paused || video.ended) { if (video.ended && !st.done) finish(); paintDemo(null, dt); return; }
      const ts = root.performance.now(); if (ts <= st.lastTs) return; st.lastTs = ts;
      let r; try { r = st.lm.detectForVideo(video, ts); } catch (e) { msg.textContent = 'Pose detection stopped: ' + (e && e.message || e); return; }
      const t = st.src === 'file' ? video.currentTime : ts / 1000;
      const info = st.ses.push(r.landmarks && r.landmarks[0], t, video.videoWidth / video.videoHeight);
      drawPose(r.landmarks && r.landmarks[0], info); paintDemo(info, dt); show(info);
    }
    function drawPose(lms, info) {
      const w = pc.clientWidth, h = pc.clientHeight, dpr = Math.min(2, root.devicePixelRatio || 1);
      if (pc.width !== Math.round(w * dpr)) { pc.width = Math.round(w * dpr); pc.height = Math.round(h * dpr); }
      const g = pc.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      if (!lms || !video.videoWidth) return;
      const s = Math.min(w / video.videoWidth, h / video.videoHeight), vw = video.videoWidth * s, vh = video.videoHeight * s, ox = (w - vw) / 2, oy = (h - vh) / 2;
      const P = i => [ox + lms[i].x * vw, oy + lms[i].y * vh];
      const bad = new Set(); if (info && info.live) for (const [m, l] of Object.entries(info.live)) if (l.off) (MARK[m] || []).forEach(p => bad.add(p.join()));
      g.lineWidth = 5; g.lineCap = 'round';
      for (const [a, b] of BONES) { if ((lms[a].visibility || 1) < 0.5 || (lms[b].visibility || 1) < 0.5) continue; g.strokeStyle = bad.has(a + ',' + b) ? '#d9392c' : '#5cc98a'; g.beginPath(); g.moveTo(...P(a)); g.lineTo(...P(b)); g.stroke(); }
      g.fillStyle = '#fff'; for (const i of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { const [x, y] = P(i); g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); }
    }
    function paintDemo(info, dt) {
      const E3 = root.Exercise3D; if (!E3 || !E3.has(id)) return;
      const w = dc.clientWidth, h = dc.clientHeight, dpr = Math.min(2, root.devicePixelRatio || 1);
      if (dc.width !== Math.round(w * dpr)) { dc.width = Math.round(w * dpr); dc.height = Math.round(h * dpr); }
      const g = dc.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // the demo follows you: at your matched point of the rep while you are seen, playing on its own otherwise
      st.free = info && info.seen ? info.phase : (st.free + dt / (D.period || 3)) % 1;
      E3.paint(g, w, h, id, { t: st.free, view: 'side', yaw: 0.7, pitch: 0.15, zoom: 1 });
    }
    function show(info) {
      msg.textContent = info.seen ? '' : info.cue;
      $('.fc-cue').textContent = info.seen ? (info.cue || 'Matches the demo') : '';
      const reps = st.ses.reps;
      if (reps.length !== st.shown) {
        st.shown = reps.length; const r = reps[reps.length - 1];
        $('.fc-reps b').textContent = String(reps.length);
        $('.fc-last').innerHTML = '<b>Rep ' + reps.length + ': ' + r.score + '/100</b>' + (r.fixes.length ? '<ul>' + r.fixes.map(f => '<li class="fc-bad">' + esc(f) + '</li>').join('') + '</ul>' : ' <span class="fc-ok">matches the demo ✓</span>');
        if (root.navigator.vibrate) try { root.navigator.vibrate(r.fixes.length ? [40, 60, 40] : 30); } catch (e) { }
      }
    }
    function finish() {
      st.done = true; stopSrc();
      const s = st.ses.summary();
      $('.fc-cue').textContent = '';
      $('.fc-last').innerHTML = s.reps ? '<b>' + s.reps + ' reps · average ' + s.score + '/100</b>' + (s.top.length ? '<ul>' + s.top.map(x => '<li class="fc-bad">' + esc(x.text) + ' <small>(' + x.reps + ' of ' + s.reps + ' reps)</small></li>').join('') + '</ul>' : '<p class="fc-ok">Every rep matched the demo ✓</p>')
        : '<p>No full reps seen. Keep your whole body in view and do the full movement.</p>';
      msg.textContent = 'Finished. Use a video or close.';
    }
  }
  function close() {
    const st = cur; if (!st) return; cur = null;
    root.cancelAnimationFrame(st.raf); st.stop && st.stop(); st.offBack && st.offBack(); st.el.remove();
  }
  if (root.document && root.document.addEventListener) root.document.addEventListener('click', ev => {
    const t = ev.target.closest && ev.target.closest('[data-fc-open],[data-fc-toggle]'); if (!t) return;
    ev.preventDefault(); ev.stopPropagation();
    if (t.hasAttribute('data-fc-open')) return open(t.getAttribute('data-fc-open'));
    setEnabled(!enabled()); t.setAttribute('aria-checked', String(enabled()));
    if (typeof root.render === 'function') try { root.render(); } catch (e) { }
  }, true);

  const api = { has, offer, enabled, setEnabled, ids, template, demo, joints, angles, session, settingsHtml, open, close, loadPose, isOpen: () => !!cur, MP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FormCheck = api;
})(typeof window !== 'undefined' ? window : globalThis);
