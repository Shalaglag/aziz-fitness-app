#!/usr/bin/env node
// Straight views that equipment hides: for each app 3D demo, checks the Front and Side card views at 4 phases of the rep
// with rays from the camera to the head, chest, forearms and shins. When gear (plates, rack uprights, machine frames) is in
// the way, it tries lifting the camera in 0.15 rad steps (up to 0.6) and keeps the smallest lift that clears the most.
// Writes exercises.json `views` {id: {front|side: lift}} (paint() adds it to the view's elevation; drags are not changed).
// Run after importing recipes: node tools/exercise-3d/view_fix.js [id ...]   (needs Playwright's Chromium)
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '../..'), JSONF = path.join(ROOT, 'modules/exercise-3d/exercises.json');
const TYPES = { '.js': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png' };
const PAGE = '<!doctype html><body><script src="/modules/exercise-anim/exercise-anim.js"></script><script src="/e3d.js"></script>';
const LIFTS = [0, 0.15, 0.3, 0.45, 0.6], MARKS = ['head', 'spine03', 'lowerarm01L', 'lowerarm01R', 'lowerleg01L', 'lowerleg01R'];
if (process.argv[2] === '--merge') {   // node view_fix.js --merge part.json ...: results of all shards -> exercises.json
  const views = {}; for (const f of process.argv.slice(3)) for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) if (v) views[k] = v;
  writeViews(views); process.exit(0);
}
(async () => {
  const only = process.argv.slice(2), data = JSON.parse(fs.readFileSync(JSONF, 'utf8'));
  const server = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    if (u === '/p.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(PAGE); }
    if (u === '/e3d.js') {   // the app module with its renderer state exposed to this tool only
      const s = fs.readFileSync(path.join(ROOT, 'modules/exercise-3d/exercise-3d.js'), 'utf8').replace('const api = { core,', 'const api = { _gl: () => gl, core,');
      r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(s);
    }
    const f = path.join(ROOT, path.normalize(u));
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
  }).listen(0);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage();
  await p.goto(`http://127.0.0.1:${server.address().port}/p.html`);
  await p.evaluate(d => { window.EXERCISE_3D = Object.assign({}, d, { base: '/app/', views: {} }); }, data);
  await p.evaluate(() => window.Exercise3D.load());
  // VIEW_SHARD=i/n checks every n-th exercise and writes only its results to VIEW_PART (merge the parts with --merge part ...)
  const [si, sn] = (process.env.VIEW_SHARD || '0/1').split('/').map(Number);
  const ids = (await p.evaluate(() => window.Exercise3D.ids())).filter(i => !only.length || only.includes(i)).filter((_, i) => i % sn === si);
  const views = only.length ? Object.assign({}, data.views || {}) : {};
  for (const id of ids) {
    const res = await p.evaluate(({ id, LIFTS, MARKS }) => {
      const E = window.Exercise3D, A = window.ExerciseAnim, d = A.defs[id], g = document.createElement('canvas').getContext('2d');
      const st0 = { yaw: A.views['3d'](d), pitch: (d.cam && d.cam.pitch) || 0.15, zoom: 1 };
      E.paint(g, 380, 210, id, Object.assign({ t: 0, view: '3d' }, st0));
      const gl = E._gl(), TH = gl.THREE, ray = new TH.Raycaster(), bones = {};
      gl.rig.mesh.skeleton.bones.forEach(bn => { bones[bn.name] = bn; });
      const gear = []; gl.scene.traverse(o => { if (o.isMesh && o !== gl.rig.mesh && !(o.material && o.material.isShadowMaterial)) gear.push(o); });
      const out = {};
      for (const view of ['front', 'side']) {
        const score = []; for (const lift of LIFTS) { score.push((lift => {
          window.EXERCISE_3D.views[id] = { [view]: lift }; let n = 0;
          for (const t of [0, 0.25, 0.5, 0.75]) {
            E.paint(g, 380, 210, id, Object.assign({ t, view }, st0));
            const cp = gl.camera.position.clone();
            for (const m of MARKS) { const bn = bones[m]; if (!bn) continue; const pw = bn.getWorldPosition(new TH.Vector3()), dv = pw.clone().sub(cp), L = dv.length();
              ray.set(cp, dv.normalize()); ray.far = L - 0.1; if (ray.intersectObjects(gear, false).length) n++; }
          }
          return n;
        })(lift)); if (!score[score.length - 1]) break; }   // stop at the first lift that sees everything
        const best = Math.min(...score), k = score.indexOf(best);
        // lift only for a clear gain: small gains traded a readable view for a top-down one
        if (score[0] - best >= 2 && best <= 0.65 * score[0]) out[view] = { lift: LIFTS[k], before: score[0], after: best };
      }
      window.EXERCISE_3D.views[id] = {};
      return out;
    }, { id, LIFTS, MARKS });
    const v = {}; for (const k in res) v[k] = res[k].lift;
    if (Object.keys(v).length) { views[id] = v; console.log(id, JSON.stringify(res)); } else delete views[id];
  }
  if (process.env.VIEW_PART) { fs.writeFileSync(process.env.VIEW_PART, JSON.stringify(Object.fromEntries(ids.map(i => [i, views[i] || null])))); console.log('part done: ' + ids.length); await b.close(); server.close(); return; }
  writeViews(views);
  await b.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
function writeViews(views) {
  // splice only the `views` block (kept last) so the rest of the file keeps import_recipes.py's formatting
  const keys = Object.keys(views).sort(), body = keys.map(k => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(views[k])).join(',\n');
  let txt = fs.readFileSync(JSONF, 'utf8').replace(/,\n "views": \{[\s\S]*?\n \}(?=\n\}\s*$)/, '');
  txt = txt.replace(/\n\}\s*$/, ',\n "views": {' + (keys.length ? '\n' + body + '\n ' : '') + '}\n}\n');
  JSON.parse(txt); fs.writeFileSync(JSONF, txt);
  console.log('views lifted: ' + keys.length);
}
