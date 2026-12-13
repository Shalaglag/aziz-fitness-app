const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const FC = require('./form-check.js'), DATA = require('./exercises.json'), REF = require('./reference.json');
const ROOT = path.join(__dirname, '../..');

// A side-view stick body built from the angles the check measures (degrees; lean = torso from vertical, forward +).
// u(θ) points θ degrees forward of straight up.
const u = d => [Math.sin(d * Math.PI / 180), Math.cos(d * Math.PI / 180), 0];
const add = (p, d, l) => [p[0] + d[0] * l, p[1] + d[1] * l, p[2] + d[2] * l];
function body({ knee, hip, lean, shoulder, elbow }, sides) {
  const tt = lean - hip, ts = tt + knee, out = {};
  for (const [s, z] of [['L', 0.15], ['R', -0.15]]) {
    const o = (sides && sides[s]) || {}, k = o.knee == null ? 0 : o.knee;
    const ankle = [0, 0.08, z], kn = add(ankle, u(ts + k), 0.43), hp = add(kn, u(tt), 0.43), sh = add(hp, u(lean), 0.5);
    const ta = lean + 180 - shoulder, el = add(sh, u(ta), 0.3), wr = add(el, u(ta - elbow), 0.27);
    Object.assign(out, { ['ankle' + s]: ankle, ['knee' + s]: kn, ['hip' + s]: hp, ['shoulder' + s]: sh, ['elbow' + s]: el, ['wrist' + s]: wr });
  }
  return out;
}
// play a demo's own reference rep through a session: reps times, at speed, part of the way (depth), with extra changes
function play(id, { reps = 3, speed = 1, depth = 1, change } = {}) {
  const D = FC.demo(id), ses = FC.session(id, { frame: 'yup' }), fps = 30;
  const steps = Math.round(D.period / speed * fps);
  let t = 0;
  for (let i = 0; i < 15; i++) ses.push(body(D.tr[0]), (t++) / fps);
  for (let r = 0; r < reps; r++) for (let i = 0; i < steps; i++) {
    const f = Object.assign({}, D.tr[Math.floor(i / steps * D.n)]), d = D.drive;
    f[D.tp.drive] = D.lo + (f[D.tp.drive] - D.lo) * depth; if (D.tp.drive === 'knee') f.hip = D.tr[0].hip + (f.hip - D.tr[0].hip) * depth;
    if (change) change(f, i / steps);
    ses.push(body(f), (t++) / fps);
  }
  for (let i = 0; i < 15; i++) ses.push(body(D.tr[0]), (t++) / fps);
  return ses;
}
const failed = ses => [...new Set(ses.reps.flatMap(r => r.checks.filter(c => !c.ok).map(c => c.key)))];

test('angles: straight standing is 0, a right-angle knee is 90', () => {
  const a = FC.angles(FC.joints(body({ knee: 0, hip: 0, lean: 0, shoulder: 0, elbow: 0 }), 'yup'));
  for (const k of ['knee', 'hip', 'elbow', 'shoulder', 'lean']) assert.ok(Math.abs(a[k]) < 0.01, k + ' ' + a[k]);
  const b = FC.angles(FC.joints(body({ knee: 90, hip: 100, lean: 30, shoulder: 45, elbow: 120 }), 'yup'));
  for (const [k, v] of Object.entries({ knee: 90, hip: 100, lean: 30, shoulder: 45, elbow: 120 })) assert.ok(Math.abs(b[k] - v) < 0.01, k + ' ' + b[k]);
});

test('MediaPipe landmarks: picture y down is turned y up; the better-seen side is used; unseen legs pause it', () => {
  const pts = body({ knee: 10, hip: 10, lean: 0, shoulder: 0, elbow: 0 }), lms = [];
  for (const [n, i] of Object.entries(FC.MP)) lms[i] = { x: pts[n][0], y: -pts[n][1], z: -pts[n][2], visibility: 0.99 };
  for (let i = 0; i < 33; i++) lms[i] = lms[i] || { x: 0, y: 0, z: 0, visibility: 0.99 };
  const a = FC.angles(FC.joints(lms));
  assert.ok(Math.abs(a.knee - 10) < 0.01 && a.lean < 0.01);
  const ses = FC.session('bodyweight-squat'); assert.equal(ses.push(lms, 0).seen, true);
  lms[FC.MP.ankleL].visibility = 0.2; const r1 = ses.push(lms, 0.03);
  assert.equal(r1.seen, true); assert.equal(r1.side, 'R', 'uses the better-seen side');
  lms[FC.MP.ankleR].visibility = 0.3; const r = ses.push(lms, 0.06);
  assert.equal(r.seen, false); assert.match(r.cue, /whole body/);
});

test('the demo itself passes: reps counted, nothing to fix', () => {
  for (const id of FC.ids()) {
    const ses = play(id);
    assert.equal(ses.reps.length, 3, id + ' reps');
    assert.deepEqual(failed(ses), [], id + ' ' + JSON.stringify(ses.reps[0].checks));
    assert.ok(ses.summary().score >= 95, id + ' score ' + ses.summary().score);
  }
});

test('squat: shallow, leaning and rushed reps are caught', () => {
  assert.ok(failed(play('squat-barbell', { depth: 0.5 })).includes('depth'));
  assert.ok(failed(play('squat-barbell', { change: f => { f.lean += 25 * Math.min(1, f.knee / 80); } })).includes('lean'));
  const fast = play('squat-barbell', { speed: 3 });
  assert.equal(fast.reps.length, 3); assert.ok(failed(fast).includes('tempo'));
  assert.match(fast.summary().top.find(x => x.key === 'tempo').text, /Slow down the lowering/);
});

test('curl: half reps, elbows drifting forward and swinging are caught', () => {
  assert.ok(failed(play('bicep-curl-dumbbell', { depth: 0.55 })).includes('top'));
  assert.ok(failed(play('bicep-curl-dumbbell', { change: (f, p) => { f.shoulder += 40 * Math.sin(p * Math.PI); } })).includes('elbows'));
  assert.ok(failed(play('bicep-curl-dumbbell', { change: (f, p) => { f.lean += 15 * Math.sin(2 * Math.PI * p); } })).includes('swing'));
  const short = FC.session('bicep-curl-barbell', { frame: 'yup' }), D = FC.demo('bicep-curl-barbell');   // never straightens below 60°
  for (let r = 0; r < 2; r++) for (let i = 0; i < 90; i++) { const f = Object.assign({}, D.tr[Math.floor(i / 90 * D.n)]); f.elbow = Math.max(60, f.elbow); short.push(body(f), (r * 90 + i) / 30); }
  assert.ok(failed(short).includes('bottom'));
});

test('a one-frame detection blip is not a rep', () => {
  const D = FC.demo('squat-barbell'), ses = FC.session('squat-barbell', { frame: 'yup' }), top = D.tr[0];
  for (let i = 0; i < 60; i++) ses.push(body(i === 30 || i === 31 ? Object.assign({}, top, { knee: D.hi, hip: D.peak.hip, lean: D.peak.lean }) : top), i / 30);
  assert.equal(ses.reps.length, 0);
});

test('the demo follows you: matched phase is on the right half of the rep', () => {
  const D = FC.demo('squat-barbell'), ses = FC.session('squat-barbell', { frame: 'yup' });
  let info; for (let i = 0; i <= D.ip; i++) info = ses.push(body(D.tr[i]), i / 30);
  assert.ok(Math.abs(info.phase - D.ip / D.n) < 0.05, 'at the bottom ' + info.phase);
  for (let i = D.ip; i < D.ip + 15; i++) info = ses.push(body(D.tr[i]), (D.n + i) / 30);
  assert.ok(info.phase > D.ip / D.n, 'coming up after the bottom');
});

test('off unless switched on; offered only for exercises with a demo reference', () => {
  const store = {}; global.localStorage = { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } };
  try {
    assert.equal(FC.enabled(), false); assert.equal(FC.offer('squat-barbell'), false);
    FC.setEnabled(true); assert.equal(FC.offer('squat-barbell'), true); assert.equal(FC.offer('bench-press-barbell'), false);
    assert.match(FC.settingsHtml(), /role="switch" aria-checked="true" data-fc-toggle/);
    assert.match(FC.settingsHtml(), /nothing is recorded, saved or sent|Nothing is recorded, saved or sent/);
    FC.setEnabled(false); assert.equal(FC.enabled(), false);
  } finally { delete global.localStorage; }
});

test('data: every exercise has a template, a 3D demo and a reference rep from the current demos', () => {
  const recipes = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/3d/rx/recipes.json'), 'utf8'));
  for (const [id, e] of Object.entries(DATA.exercises)) {
    assert.ok(DATA.templates[e.template], id + ' template');
    assert.ok(recipes[id], id + ' has a 3D demo');
    const r = REF.exercises[id]; assert.ok(r && r.track.length === REF.steps, id + ' reference');
    assert.ok(r.seen && r.seen.length === REF.steps && r.seen.every(f => ['knee', 'hip', 'elbow', 'shoulder', 'lean'].every(k => Number.isFinite(f[k]))), id + ' has the demo as the detector reads it (node tools/form-check/selftest.cjs --seen)');
    assert.ok(Math.abs(r.period - recipes[id].tempo.reduce((s, x) => s + x[1], 0)) < 0.02, id + ' reference matches the demo loop (re-run tools/form-check/make-reference.mjs)');
  }
  assert.ok(FC.ids().length >= 6);
  for (const f of ['vision_bundle.mjs', 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm', 'pose_landmarker_full.task', 'LICENSE', 'NOTICE'])
    assert.ok(fs.existsSync(path.join(ROOT, 'app/vendor/mediapipe-1.4.0', f)), f + ' bundled (no download at run time)');
  const src = fs.readFileSync(path.join(__dirname, 'form-check.js'), 'utf8');
  assert.ok(!/https?:\/\//.test(src.replace(/^\s*\/\/.*$/gm, '')), 'no network addresses in the module');
});
