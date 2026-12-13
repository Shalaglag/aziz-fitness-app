#!/usr/bin/env node
// Best starting view per demo: renders each app 3D demo from the card's 3D, Front, Side and Top views at 4 moments of the
// rep, once with the worked muscles coloured and once without, and counts the screen pixels that change (red = main
// muscle counts double). The view that shows the most worked muscle wins; 3D (the reviewed recipe camera) stays unless
// another view shows at least 25% more. Top is measured and logged but never picked as the starting view: it hides
// the movement's shape, so it stays a button.
// Writes exercises.json `best` {id: 'front' | 'side' | 'top'} (ids that keep 3D are left out). The card starts there.
// Run after importing recipes or view_fix.js: node tools/exercise-3d/best_view.js [id ...]   (needs Playwright's Chromium)
// Parallel: BEST_SHARD=i/n BEST_PART=part_i.json for each part, then node best_view.js --merge part_*.json
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '../..'), JSONF = path.join(ROOT, 'modules/exercise-3d/exercises.json');
const TYPES = { '.js': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png' };
const PAGE = '<!doctype html><body><script src="/modules/exercise-anim/exercise-anim.js"></script><script src="/modules/exercise-3d/exercise-3d.js"></script>';
const VIEWS = ['3d', 'front', 'side', 'top'], NEED = { front: 1.25, side: 1.25 };
if (process.argv[2] === '--merge') {
  const best = {}; for (const f of process.argv.slice(3)) Object.assign(best, JSON.parse(fs.readFileSync(f, 'utf8')));
  writeBest(best); process.exit(0);
}
(async () => {
  const { chromium } = require('playwright');
  const only = process.argv.slice(2), data = JSON.parse(fs.readFileSync(JSONF, 'utf8'));
  const server = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    if (u === '/p.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(PAGE); }
    const f = path.join(ROOT, path.normalize(u));
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
  }).listen(0);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage();
  await p.goto(`http://127.0.0.1:${server.address().port}/p.html`);
  await p.evaluate(d => { window.EXERCISE_3D = Object.assign({}, d, { base: '/app/', best: {} }); }, data);
  await p.evaluate(() => window.Exercise3D.load());
  const [si, sn] = (process.env.BEST_SHARD || '0/1').split('/').map(Number);
  const ids = (await p.evaluate(() => window.Exercise3D.ids())).filter(i => !only.length || only.includes(i)).filter((_, i) => i % sn === si);
  const out = only.length ? Object.assign({}, data.best || {}) : {};
  for (const id of ids) {
    const sc = await p.evaluate(({ id, VIEWS }) => {
      const E = window.Exercise3D, A = window.ExerciseAnim, d = A.defs[id], W = 380, H = 210;
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d', { willReadFrequently: true });
      const shot = st => { E.paint(g, W, H, id, st); return g.getImageData(0, 0, W, H).data; };
      const res = {};
      for (const view of VIEWS) {
        let s = 0;
        for (const t of [0.1, 0.35, 0.6, 0.85]) {
          const st = { t, view, yaw: A.views[view](d), pitch: 0.15, zoom: 1, pulse: false };
          const on = shot(Object.assign({}, st, { muscles: true })), off = shot(Object.assign({}, st, { muscles: false }));
          for (let i = 0; i < on.length; i += 4) {
            const dd = Math.abs(on[i] - off[i]) + Math.abs(on[i + 1] - off[i + 1]) + Math.abs(on[i + 2] - off[i + 2]);
            if (dd > 40) s += on[i] - on[i + 1] > 70 ? 2 : 1;   // red (main muscle) counts double, amber once
          }
        }
        res[view] = s / 4;
      }
      return res;
    }, { id, VIEWS });
    let pick = '3d';
    for (const v of ['front', 'side']) if (sc[v] >= NEED[v] * sc['3d'] && sc[v] > (pick === '3d' ? 0 : sc[pick])) pick = v;
    if (pick !== '3d') out[id] = pick; else delete out[id];
    console.log(id, pick, JSON.stringify(Object.fromEntries(Object.entries(sc).map(([k, v]) => [k, Math.round(v)]))));
  }
  if (process.env.BEST_PART) { fs.writeFileSync(process.env.BEST_PART, JSON.stringify(Object.fromEntries(ids.filter(i => out[i]).map(i => [i, out[i]])))); console.log('part done: ' + ids.length); }
  else writeBest(out);
  await b.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
function writeBest(best) {
  // splice only the `best` block, kept just before `views` (which view_fix.js keeps last)
  const keys = Object.keys(best).sort(), body = keys.map(k => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(best[k])).join(',\n');
  let txt = fs.readFileSync(JSONF, 'utf8').replace(/\n "best": \{[\s\S]*?\n \},(?=\n "views")/, '');
  txt = txt.replace(/\n "views": \{/, '\n "best": {' + (keys.length ? '\n' + body + '\n ' : '') + '},\n "views": {');
  JSON.parse(txt); fs.writeFileSync(JSONF, txt);
  console.log('best views set: ' + keys.length);
}
