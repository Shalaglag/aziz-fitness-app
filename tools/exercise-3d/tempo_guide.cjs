#!/usr/bin/env node
// Rep tempo guide (Dec 13 2026): which moving parts of each demo's tempo are the LIFT (the working, concentric part)
// and which are the LOWER (the controlled return). The card's tempo bar and the "Lift 1.1 s · Lower 1.4 s" line read it.
// For every 'move' / 'swing' segment of a recipe's tempo it poses the demo at the start and end of the segment and measures
//   cable: total cable length pulled out of every cable/stack machine (stack rises = lift)
//   load:  height of the held bar, or of the hands when nothing is held as a bar
//   body:  height of the pelvis and chest (push-up, pull-up, dip, squat with fixed hands)
//   feet:  height of the feet (leg extension, lying leg curl, leg raises)
// Writes exercises.json `tempo` {id: 'huhd…' (one letter per recipe tempo segment) | 'static'}.
// Run after an import: node tools/exercise-3d/tempo_guide.cjs [--print]   (needs Playwright's Chromium)
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '../..'), JSONF = path.join(ROOT, 'modules/exercise-3d/exercises.json');
const TYPES = { '.js': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png', '.bin': 'application/octet-stream' };
const PAGE = `<!doctype html><body><script type="module">
import * as THREE from '/app/vendor/three-r160/three.module.min.js';
import { GLTFLoader } from '/app/vendor/three-r160/GLTFLoader.js';
import * as E from '/app/3d/rx/engine.js'; import * as G from '/app/3d/rx/gear.js'; import '/app/3d/rx/gear_all.js';
const get = (f, k) => fetch('/app/3d/rx/' + f).then(r => r[k]());
const [buf, meta, recipes, cache] = await Promise.all([get('body.glb', 'arrayBuffer'), get('body_meta.json', 'json'), get('recipes.json', 'json'), get('gripcache.json', 'json')]);
const gltf = await new GLTFLoader().parseAsync(buf, '/app/3d/rx/'); const rig = new E.Rig(gltf, meta);
if (cache && cache.verts === rig.mesh.geometry.attributes.position.count) rig.loadGripCache(cache.models);
const scene = new THREE.Scene(); scene.add(gltf.scene);
const bw = new THREE.Vector3(), boneY = n => { const b = rig.mesh.skeleton.getBoneByName(n); return b ? b.getWorldPosition(bw).y : null; };
const bones = rig.mesh.skeleton.bones.map(b => b.name);
const pick = re => bones.filter(n => re.test(n));
const FEET = pick(/^foot\\.?(L|R)$/), PELV = pick(/^(root|pelvis\\.?L|pelvis\\.?R)$/), CHEST = pick(/^(spine01|spine02|neck01)$/), HANDS = pick(/^wrist\\.?(L|R)$/);
const avgY = l => l.length ? l.map(boneY).reduce((a, b) => a + b, 0) / l.length : 0;
window.measure = id => {
  const r = recipes[id]; const ps = new E.Poser(rig, r), gear = G.buildGear(r, scene);
  const sample = t => { const o = ps.solve(t); let cab = 0; for (const p of gear) { p.update && p.update(o); const c = p.calib; if (c && c.last != null) cab += c.last; }
    const load = o.bar ? o.bar.y : avgY(HANDS); return { cab, load, body: (avgY(PELV) + avgY(CHEST)) / 2, feet: avgY(FEET) }; };
  const segs = ps.segs.map(s => { if (s.kind === 'hold') return { kind: s.kind, to: s.to, d: +(s.t1 - s.t0).toFixed(2) };
    const a = sample(s.t0 + 1e-4), b = sample(s.t1 - 1e-4), d = {}; for (const k in a) d[k] = +(b[k] - a[k]).toFixed(3);
    return { kind: s.kind, from: s.from, to: s.to, d: +(s.t1 - s.t0).toFixed(2), delta: d }; });
  for (const p of gear) if (p.group) { scene.remove(p.group); p.group.traverse(o => o.geometry && o.geometry.dispose()); }
  return { id, name: r.name, template: r.template, kit: (r.equipment || []).map(e => e.kit).join(' '), segs };
};
window.ids = Object.keys(recipes); window.ready = true;
</script>`;
// Each tempo segment gets one letter: u = lift (working part), d = lower (controlled return), h = pause, m = move
// (alternating sides, swings, combined moves: no lift/lower named). Order of evidence:
//   1. OVERRIDE / STATIC / ALT by app id (checked by eye on the Dec 13 2026 run)
//   2. the recipe's own timing: every reviewed demo lifts faster than it lowers (about 1.0 s up, 1.4 s down), so when a
//      rep has two or more strokes (moves between pauses) of clearly different length, the faster ones are the lift
//   3. the measured signal (cable, load, body, feet) when the strokes take the same time (deadlifts, lunges, step-ups)
// Demos with no pause at all (bikes, rowers, runs) are continuous and get no guide.
const STATIC = ['plank', 'side-plank', 'hollow-hold', 'dead-hang', 'wall-sit', 'copenhagen-plank'];
const ALT = ['bicycle-crunch', 'bird-dog', 'dead-bug', 'flutter-kick', 'mountain-climber', 'jump-rope', 'russian-twist', 'russian-twist-weighted',
  'pallof-press-cable', 'torso-rotation-machine', 'swimming', 'turkish-get-up-kettlebell', 'burpee', 'stair-climber', 'stair-climber-stepmill', 'zottman-curl-dumbbell', 'side-bend-dumbbell'];
const PHYS = ['thruster-barbell', 'power-clean-barbell', 'push-press-barbell'];
const CONT = ['rowing-machine', 'ski-erg'];   // cardio machines: one steady stroke, no guide   // multi-stroke lifts whose timing doesn't say which part works
const LIFT_TO = { 'kettlebell-swing': ['top'] };
function decide(m) {
  const segs = m.segs;
  if (!segs.some(s => s.kind === 'hold') || CONT.includes(m.id)) return null;   // continuous
  if (STATIC.includes(m.id)) return { code: 'static', why: 'static' };
  const strokes = []; let cur = null;
  segs.forEach((s, i) => { if (s.kind === 'hold') { cur = null; return; } if (!cur) strokes.push(cur = { idx: [], d: 0, to: null }); cur.idx.push(i); cur.d += s.d; cur.to = s.to; });
  const code = segs.map(s => (s.kind === 'hold' ? 'h' : 'm'));
  const mark = (lift, why) => { strokes.forEach(st => st.idx.forEach(i => { code[i] = lift(st) ? 'u' : 'd'; })); return { code: code.join(''), why }; };
  if (ALT.includes(m.id)) return { code: code.join(''), why: 'alternating' };
  if (LIFT_TO[m.id]) return mark(st => LIFT_TO[m.id].includes(st.to), 'override');
  const ds = strokes.map(s => s.d), lo = Math.min(...ds), hi = Math.max(...ds);
  if (!PHYS.includes(m.id) && strokes.length >= 2 && hi > lo * 1.1) return mark(st => st.d <= lo * 1.05, 'timing');
  if (PHYS.includes(m.id)) { const k = 'load'; segs.forEach((s, i) => { if (s.delta) code[i] = s.delta[k] > 0 ? 'u' : 'd'; }); return { code: code.join(''), why: 'load per move' }; }
  for (const [k, min] of [['cab', 0.04], ['load', 0.05], ['body', 0.05], ['feet', 0.05]]) {
    const dl = st => st.idx.reduce((n, i) => n + (segs[i].delta ? segs[i].delta[k] : 0), 0);
    if (strokes.some(st => dl(st) >= min) && strokes.some(st => dl(st) <= -min)) return mark(st => dl(st) > 0, k);
  }
  return { code: code.join(''), why: 'unsure' };
}
(async () => {
  const { chromium } = require('playwright');
  const server = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    if (u === '/p.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(PAGE); }
    const f = path.join(ROOT, path.normalize(u));
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
  }).listen(0);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage(); p.on('pageerror', e => console.error(e.message));
  await p.goto(`http://127.0.0.1:${server.address().port}/p.html`);
  await p.waitForFunction(() => window.ready, null, { timeout: 120000 });
  const data = JSON.parse(fs.readFileSync(JSONF, 'utf8')), ids = (await p.evaluate(() => window.ids)).filter(i => (data.recipes || {})[i]);
  const out = {}, rows = [];
  for (const id of ids) {
    const m = await p.evaluate(id => window.measure(id), id); m.id = id;
    const d = decide(m); if (d) out[id] = d.code;
    rows.push(m.template + ' ' + id + ' [' + (d ? d.why : 'continuous') + '] ' + (d ? d.code : '-') + '  ' + m.segs.map(s => s.kind[0] + ':' + s.to).join(' '));
  }
  if (process.argv.includes('--print')) console.log(rows.sort().join('\n'));
  data.tempo = Object.fromEntries(Object.keys(out).sort().map(k => [k, out[k]]));
  const txt = fs.readFileSync(JSONF, 'utf8'), at = txt.indexOf('\n  "tempo": ');
  // keep the file's own formatting: replace (or append) only the tempo block, one exercise per line
  const block = '  "tempo": {\n' + Object.entries(data.tempo).map(([k, v]) => '    ' + JSON.stringify(k) + ': ' + JSON.stringify(v)).join(',\n') + '\n  }';
  let next;
  if (at >= 0) { let i = txt.indexOf('\n  }', at + 1); next = txt.slice(0, at + 1) + block + txt.slice(i + 4); }
  else next = txt.replace(/\n}\s*$/, ',\n' + block + '\n}\n');
  JSON.parse(next); fs.writeFileSync(JSONF, next);
  console.log('tempo guide: ' + Object.values(out).filter(c => c.includes('u')).length + ' lift/lower, ' + Object.values(out).filter(c => c === 'static').length + ' holds, ' + (ids.length - Object.keys(out).length) + ' continuous, of ' + ids.length);
  await b.close(); server.close();
})();
