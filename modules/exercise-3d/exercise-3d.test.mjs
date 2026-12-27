// node --test modules/exercise-3d/exercise-3d.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const R = new URL('../../', import.meta.url).pathname;
globalThis.window = globalThis;
require(R + 'modules/workout-logger/workout-logger.js'); require(R + 'modules/exercise-anim/exercise-anim.js');
const X = require(R + 'modules/exercise-3d/exercise-3d.js');
const DATA = JSON.parse(fs.readFileSync(R + 'modules/exercise-3d/exercises.json', 'utf8'));
const META = JSON.parse(fs.readFileSync(R + 'modules/exercise-3d/phase1-body/body_meta.json', 'utf8'));
const ids = Object.keys(DATA.exercises);

test('every 3D exercise exists in the motions, stays preview, and names only known muscles', () => {
  assert.ok(ids.length >= 3);
  for (const id of ids) {
    const e = DATA.exercises[id];
    assert.ok(window.ExerciseAnim.defs[id], id + ' has a motion');
    assert.equal(e.status, 'preview', id + ' is not reviewed yet');
    for (const m of [...(e.primary || []), ...(e.secondary || [])]) assert.ok(META.muscles.includes(m.replace(/@[LR]$/, '')), id + ': unknown muscle ' + m);
    assert.ok(['overhand', 'underhand', 'neutral'].includes(e.gripType), id + ' grip type');
  }
});

test('body meta matches the 200k body and its skeleton', () => {
  assert.ok(META.tris_body >= 190000, 'about 200k triangles');
  for (const b of ['root', 'spine02', 'wrist.L', 'finger3-3.R', 'foot.L']) assert.ok(META.bones.includes(b), b);
  assert.ok(fs.statSync(R + 'modules/exercise-3d/phase1-body/body.glb').size < 6.5e6, 'body.glb stays compact');
});

test('engine poses each exercise with the hands on the handle and the fingers closed', async () => {
  const THREE = await import(R + 'app/vendor/three-r160/three.module.min.js');
  const { GLTFLoader } = await import(R + 'app/vendor/three-r160/GLTFLoader.js');
  const buf = fs.readFileSync(R + 'modules/exercise-3d/phase1-body/body.glb');
  const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), '');
  const e = X.core(THREE, gltf, META, { data: DATA });
  for (const id of ids) {
    assert.ok(e.setExercise(id), id);
    for (const t of [0, 0.25, 0.5, 0.75]) {
      e.pose(t);
      const c = e.contacts();
      const grips = Object.keys(c).filter(k => /grip/.test(k));
      assert.ok(grips.length >= 1, id + ' holds a handle');
      for (const k of grips) assert.ok(c[k].pos.every(Number.isFinite), id + ' ' + k);
    }
  }
  const g = e.solveGrip('L', 0.016 / e.K);
  const curl = g.F.f.map(a => (a[0] + a[1] + a[2]) * 180 / Math.PI);
  assert.ok(curl.every(d => d > 90), 'fingers wrap the handle: ' + curl.map(Math.round));
  assert.ok(g.thumbGapMm < 12, 'thumb closes on the handle: ' + g.thumbGapMm.toFixed(1) + ' mm');
});

test('both hands on one spot (goblet squat, landmine) keep the equipment in place', async () => {
  const THREE = await import(R + 'app/vendor/three-r160/three.module.min.js');
  const { GLTFLoader } = await import(R + 'app/vendor/three-r160/GLTFLoader.js');
  const buf = fs.readFileSync(R + 'modules/exercise-3d/phase1-body/body.glb');
  const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), '');
  const e = X.core(THREE, gltf, META, { data: { exercises: {} } });
  for (const id of ['goblet-squat-dumbbell', 'landmine-press']) {
    const cur = e.setExercise(id);
    assert.ok(Number.isFinite(cur.radius) && Number.isFinite(cur.center.x), id + ' framing');
    for (const sh of cur.shapes) for (const k of ['a', 'b', 'c']) if (sh[k]) assert.ok(sh[k].every(Number.isFinite), id + ' equipment point ' + k);
  }
});

test('reviewed recipe demos: app ids only, held exercises left out, files in place', () => {
  const rx = DATA.recipes || {}, ids = Object.keys(rx);
  assert.ok(ids.length >= 300, 'about 312 demos');
  for (const id of ids) { assert.ok(window.ExerciseAnim.defs[id], id + ' is an app exercise with a card'); assert.ok(rx[id] > 1 && rx[id] < 20, id + ' loop seconds'); }
  for (const id of DATA.recipesSource.held) assert.ok(!rx[id], id + ' is held back for a redo');
  const recipes = JSON.parse(fs.readFileSync(R + 'app/3d/rx/recipes.json', 'utf8'));
  assert.deepEqual(Object.keys(recipes).sort(), ids.sort(), 'recipes.json matches the list');
  for (const f of ['engine.js', 'gear.js', 'gear_all.js', 'gymkit.js']) { const s = fs.readFileSync(R + 'app/3d/rx/' + f, 'utf8'); assert.ok(!/from 'three'/.test(s), f + ' imports the vendored three.js'); }
  for (const f of ['body.glb', 'body_meta.json', 'gripcache.json']) assert.ok(fs.existsSync(R + 'app/3d/rx/' + f), f);
  window.EXERCISE_3D = DATA; assert.ok(window.Exercise3D.has('bench-press-barbell')); for (const id of DATA.recipesSource.held) assert.ok(!window.Exercise3D.has(id) || (DATA.ttf || {})[id], id + ' keeps the old view unless TalktoFit has it');
});

test('raised straight views: only demos in the app, only Front / Side, small lifts', () => {
  const v = DATA.views || {};
  assert.ok(v['bench-press-barbell'] && v['bench-press-barbell'].side > 0, 'the pilot side view looks over the plate');
  for (const [id, e] of Object.entries(v)) {
    assert.ok(DATA.recipes[id], id + ' has a demo');
    for (const [k, lift] of Object.entries(e)) { assert.ok(['front', 'side', 'frontYaw', 'sideYaw'].includes(k), id + ' view ' + k); assert.ok(lift > 0 && lift <= (k.endsWith('Yaw') ? 0.8 : 0.6), id + ' ' + k + ' ' + lift); }
  }
});

test('speed pass (Dec 13): pre-baked muscle masks match the engine, body has no unused tangents', async () => {
  const { computeMasks } = await import(R + 'tools/exercise-3d/bake_masks.mjs');
  const { masks, verts } = await computeMasks();
  const bin = fs.readFileSync(R + 'app/3d/rx/masks.bin');
  const dec = X.decodeMasks(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length), verts);
  assert.ok(dec, 'masks.bin is for this body (' + verts + ' vertices)');
  assert.deepEqual(Object.keys(dec).sort(), Object.keys(masks).sort(), 'same muscle groups');
  let worst = 0; for (const k of Object.keys(masks)) for (let i = 0; i < verts; i++) worst = Math.max(worst, Math.abs(dec[k][i] - masks[k][i]));
  assert.ok(worst <= 0.5 / 255 + 1e-6, 'within one byte step: ' + worst);
  assert.equal(X.decodeMasks(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length), verts + 1), null, 'another body is refused');
  const cache = JSON.parse(fs.readFileSync(R + 'app/3d/rx/gripcache.json', 'utf8'));
  assert.equal(cache.verts, verts, 'grip cache still matches the body');
  const glb = fs.readFileSync(R + 'app/3d/rx/body.glb'), jl = glb.readUInt32LE(12), doc = JSON.parse(glb.subarray(20, 20 + jl).toString());
  for (const m of doc.meshes) for (const p of m.primitives) assert.ok(!p.attributes.TANGENT, 'no tangents (no normal map in the app)');
  assert.ok(!fs.existsSync(R + 'app/3d/body.glb'), 'the unused phase-1 body is no longer shipped in the app');
});

test('best starting views name only demos in the app and known views', () => {
  const b = DATA.best || {};
  for (const [id, v] of Object.entries(b)) { assert.ok(DATA.recipes[id], id + ' has a demo'); assert.ok(['front', 'side', 'top'].includes(v), id + ' view ' + v); }
  window.EXERCISE_3D = DATA; assert.equal(window.Exercise3D.best('no-such-demo'), '3d');
});

test('muscles glow only while the weight moves, and every recipe muscle has a plain name', () => {
  const tempo = [['hold', 1, 'top'], ['move', 1, 'bottom'], ['hold', 1, 'bottom'], ['move', 1, 'top']];
  const P = window.Exercise3D.pulseAt;
  assert.equal(P(tempo, 0.1), 0); assert.ok(P(tempo, 0.375) > 0.99); assert.equal(P(tempo, 0.6), 0); assert.ok(P(tempo, 0.875) > 0.99);
  const recipes = JSON.parse(fs.readFileSync(R + 'app/3d/rx/recipes.json', 'utf8')), L = window.Exercise3D.labels;
  for (const [id, r] of Object.entries(recipes)) for (const m of [...r.muscles.primary, ...r.muscles.secondary]) assert.ok(L[m], id + ': no plain name for ' + m);
});

test('common mistakes: shipped demos only, preview, patches only touch poses the recipe has', () => {
  const mx = DATA.mistakes || {}, recipes = JSON.parse(fs.readFileSync(R + 'app/3d/rx/recipes.json', 'utf8'));
  assert.ok(Object.keys(mx).length >= 10, 'the most-used exercises have mistakes');
  for (const [id, list] of Object.entries(mx)) {
    const r = recipes[id]; assert.ok(r && DATA.recipes[id], id + ' ships a demo');
    assert.equal(new Set(list.map(m => m.key)).size, list.length, id + ' unique keys');
    for (const m of list) {
      const k = id + '~' + m.key;
      assert.equal(m.status, 'preview', k + ' stays preview until Aziz looks at it');
      for (const f of ['label', 'why', 'fix']) assert.ok(typeof m[f] === 'string' && m[f].length > 3, k + ' ' + f);
      assert.ok(r.poses[m.show.pose], k + ' shows a real pose');
      assert.ok(m.show.cam.length === 3 && m.show.cam.every(Number.isFinite), k + ' camera');
      assert.ok(Object.keys(m.patch).every(f => ['base', 'poses'].includes(f)), k + ' patches only the body pose');
      for (const p of Object.keys(m.patch.poses || {})) assert.ok(r.poses[p], k + ' patches pose ' + p);
    }
  }
  window.EXERCISE_3D = DATA;
  const own = Object.keys(mx).find(id => !(DATA.ttf || {})[id]);
  if (own) assert.equal(window.Exercise3D.mistakes(own).length, mx[own].length);
  assert.deepEqual(window.Exercise3D.mistakes('no-such-exercise'), []);
});

test('card offers the Mistake button only where mistakes exist; the big view lists them with the fix', () => {
  window.EXERCISE_3D = DATA;
  const an = window.ExerciseAnim.create();
  assert.ok(an.cardHtml('squat-barbell').includes('data-ea-mx'));
  const other = Object.keys(DATA.recipes).find(id => !(DATA.mistakes || {})[id]);
  assert.ok(!an.cardHtml(other).includes('data-ea-mx'), other + ' has no mistake button');
});

test('every equipment piece the app demos draw has at least 10,000 triangles (Aziz, Nov 1)', async () => {
  const THREE = await import(R + 'app/vendor/three-r160/three.module.min.js');
  const G = await import(R + 'app/3d/rx/gear.js'); await import(R + 'app/3d/rx/gear_all.js');
  const recipes = JSON.parse(fs.readFileSync(R + 'app/3d/rx/recipes.json', 'utf8')), seen = {};
  const NOT_EQUIPMENT = new Set(['pool-water']);   // the swimming demo's water surface
  for (const r of Object.values(recipes)) for (const e of r.equipment || []) {
    if (seen[e.kit] || NOT_EQUIPMENT.has(e.kit)) continue;
    const sc = new THREE.Scene(); G.buildGear({ ...r, equipment: [e] }, sc); let t = 0;
    sc.traverse(o => { if (o.isMesh && o.visible && o.geometry && o.geometry.attributes.position) { const g = o.geometry; t += (g.index ? g.index.count : g.attributes.position.count) / 3; } });
    seen[e.kit] = t;
  }
  const low = Object.entries(seen).filter(([, t]) => t < 10000).map(([k, t]) => k + ' ' + Math.round(t));
  assert.ok(Object.keys(seen).length >= 70, 'kits built: ' + Object.keys(seen).length);
  assert.deepEqual(low, [], 'pieces under 10k triangles');
});

test('one dumbbell in both hands is held by its heads, with a cached hand pose for the head size (Dec 13)', () => {
  const recipes = JSON.parse(fs.readFileSync(R + 'app/3d/rx/recipes.json', 'utf8')), cache = JSON.parse(fs.readFileSync(R + 'app/3d/rx/gripcache.json', 'utf8')).models;
  const want = { 'goblet-squat-dumbbell': 'head', 'sumo-squat-dumbbell': 'ends', 'overhead-triceps-extension-dumbbell': 'ends', 'hip-thrust-dumbbell': 'ends', 'pullover-dumbbell': 'ends' };
  for (const [id, hold] of Object.entries(want)) { const r = recipes[id]; if (!r) continue;
    assert.equal(r.equipment.find(e => e.kit === 'dumbbell').hold, hold, id + ' hold');
    for (const s of ['L', 'R']) { const g = r.grips[s]; assert.ok(g.radius > 0.08 && g.axis, id + ' ' + s + ' grips the ~8.8 cm head');
      assert.ok(cache[`${s}|${g.radius.toFixed(4)}|${g.thumb}`], id + ' ' + s + ' hand pose is pre-solved (no first-frame stall)'); } }
  const gear = fs.readFileSync(R + 'app/3d/rx/gear.js', 'utf8');
  assert.match(gear, /function holdBoth\(/); assert.match(gear, /DB_HEAD = \{ r: 0\.0876, w: 0\.091, x: 0\.118 \}/, 'checker proxy = the drawn 20 kg head');
});

test('see-through equipment: only fixed pieces fade, never the lifted weight, and the check is throttled', () => {
  const s = fs.readFileSync(R + 'modules/exercise-3d/exercise-3d.js', 'utf8');
  assert.match(s, /p\.group && !p\.update/, 'moving gear (bar, plates, handles) is never faded');
  assert.match(s, /now - en\.stAt < 250/, 'raycasts at most 4 times a second while turning');
  assert.match(s, /seeThrough\(camera\);\s*gl\.U\.mus/, 'checked after framing, before drawing');
});

test('gear sees the grip plan in the app (one-hand cable demos draw their cable, Aziz Dec 13 "no cable")', () => {
  const s = fs.readFileSync(R + 'modules/exercise-3d/exercise-3d.js', 'utf8');
  assert.match(s, /dm\.poser = poser; dm\.period = poser\.period;[\s\S]{0,80}poser\.solve/, 'root.__demo.poser is set before the gear updates');
});

test('TalktoFit demos: app exercises, files in place, mistakes are forms the clip has, licences ship', () => {
  const ttf = DATA.ttf || {}, ids = Object.keys(ttf), T = R + 'app/3d/ttf/';
  assert.ok(ids.length >= 200, 'most exercises play TalktoFit clips');
  assert.ok(DATA.ttfSource && DATA.ttfSource.count === ids.length && DATA.ttfSource.body === 'male', 'source line');
  for (const f of ['LICENSE-talktofit.txt', 'LICENSE-gym3d.txt', 'asset.js', 'skin.js', 'paint.js']) assert.ok(fs.existsSync(R + 'app/vendor/talktofit/' + f), f);
  assert.ok(fs.existsSync(T + 'skins/male.jpg'), 'skin picture');
  const header = f => { const b = fs.readFileSync(f), start = b.readUInt32LE(4); assert.equal(b.toString('latin1', 0, 4), 'TTF1', f); return JSON.parse(b.toString('utf8', 8, start)); };
  for (const id of ids) {
    const e = ttf[id];
    assert.ok(window.ExerciseAnim.defs[id], id + ' is an app exercise with a card');
    assert.ok(e.s >= 0.3 && e.s < 120, id + ' loop seconds');
    const h = header(T + 'clips/' + e.c + '-male.bin');
    assert.ok(fs.existsSync(T + 'rigs/' + h.rig + '.bin') && fs.existsSync(T + 'rigs/' + h.rig + '.json'), id + ' rig');
    for (const n of [h.prop, h.stationary, ...(h.pieces || []).map(p => p[0]), ...(h.rigid || [])].filter(Boolean)) assert.ok(fs.existsSync(T + 'equipment/' + n + '.bin'), id + ' equipment ' + n);
    const forms = new Set([...Object.keys(h.paths), ...(h.offsets || []), ...Object.keys(h.timings || {})]);
    for (const [key, label] of e.m) { assert.ok(forms.has(key), id + ' mistake ' + key + ' is a form of the clip'); assert.ok(label.length > 3, id + ' ' + key + ' label'); }
  }
  window.EXERCISE_3D = DATA;
  const one = ids.find(id => ttf[id].m.length);
  assert.equal(window.Exercise3D.mistakes(one).length, ttf[one].m.length);
  assert.equal(window.Exercise3D.dur(one), ttf[one].s);
  assert.equal(window.Exercise3D.talktofit(one), ttf[one].c);
  assert.equal(window.Exercise3D.tempo(one), null);
  assert.ok(window.Exercise3D.ids().length >= ids.length);
});
