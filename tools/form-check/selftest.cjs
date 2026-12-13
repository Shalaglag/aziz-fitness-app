#!/usr/bin/env node
// Camera form check, end to end with the real detector: renders the app's own 3D demo body as a 30 fps video (grey
// background, the Side view the check asks the user for), runs MediaPipe Pose on every frame exactly as the phone does
// and feeds the results to FormCheck.session.
//   node tools/form-check/selftest.cjs --seen [id ...]   writes each demo's "seen" rep into modules/form-check/reference.json:
//       the demo's angles as the detector reads them (median of 3 reps per step), so you and the demo are measured
//       through the same detector and its habits (it reads hips ~20° less bent than the skeleton) cancel out.
//   node tools/form-check/selftest.cjs [id ...]          scores the demo (should pass), a shallow version (45% of the
//       way) and a rushed one (3x speed) (should be caught). Results in /tmp/form-check/selftest.json.
// Equipment is hidden in the renders (FC_GEAR=1 keeps it): the body pose is the same, and rack uprights or machine
// frames in front of the mannequin hid it from the detector (a real person in a real rack reads much better).
// FC_VIEWS=side,front,3d compares camera angles. Needs Playwright's Chromium; about 30 s per rep set on the CPU.
const fs = require('fs'), path = require('path'), http = require('http');
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright')); }
const ROOT = path.join(__dirname, '../..'), REFF = path.join(ROOT, 'modules/form-check/reference.json');
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png', '.wasm': 'application/wasm' };
const PAGE = '<!doctype html><body style="margin:0"><script src="/modules/exercise-anim/exercise-anim.js"></script><script src="/e3d.js"></script><script src="/modules/form-check/form-check.js"></script>';
const args = process.argv.slice(2), SEEN = args.includes('--seen'), only = args.filter(a => !a.startsWith('--'));
(async () => {
  const server = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    if (u === '/p.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(PAGE); }
    if (u === '/e3d.js') {   // the app module with its renderer state exposed to this tool only (to hide the equipment)
      const s = fs.readFileSync(path.join(ROOT, 'modules/exercise-3d/exercise-3d.js'), 'utf8').replace('const api = { core,', 'const api = { _gl: () => gl, core,');
      r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(s);
    }
    const f = path.join(ROOT, path.normalize(u));
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
  }).listen(0);
  const b = await chromium.launch({ executablePath: fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage(); p.on('pageerror', e => console.log('page error', e.message));
  await p.goto(`http://127.0.0.1:${server.address().port}/p.html`);
  const read = f => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const ref = read('modules/form-check/reference.json');
  await p.evaluate(([e3, fc, ref]) => { window.EXERCISE_3D = Object.assign({}, e3, { base: '/app/' }); window.FORM_CHECK = fc; window.FORM_CHECK_REF = ref; },
    [read('modules/exercise-3d/exercises.json'), read('modules/form-check/exercises.json'), SEEN ? JSON.parse(JSON.stringify(ref, (k, v) => k === 'seen' ? undefined : v)) : ref]);
  await p.evaluate(async () => { await window.Exercise3D.load(); window.__lm = await window.FormCheck.loadPose(); window.__ts = 0; });
  const ids = (await p.evaluate(() => window.FormCheck.ids())).filter(i => !only.length || only.includes(i));
  let VARIANTS = SEEN ? { seen: { depth: 1, speed: 1 } } : { demo: { depth: 1, speed: 1 }, shallow: { depth: 0.45, speed: 1 }, rushed: { depth: 1, speed: 3 } };
  if (process.env.FC_VIEWS) VARIANTS = Object.fromEntries(process.env.FC_VIEWS.split(',').map(w => ['view-' + w, { depth: 1, speed: 1, view: w }]));
  const results = {};
  for (const id of ids) for (const [vn, v] of Object.entries(VARIANTS)) {
    const res = await p.evaluate(async ({ id, v, gear, seen }) => {
      const FC = window.FormCheck, E = window.Exercise3D, D = FC.demo(id), ses = FC.session(id);
      const W = 480, H = 640, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
      const tmp = document.createElement('canvas'); tmp.width = W; tmp.height = H; const tg = tmp.getContext('2d');
      const fps = 30, reps = 3, dur = D.period * reps / v.speed + 1; let lost = 0;
      const bins = Array.from({ length: D.n }, () => []);
      // demo time -> demo phase; the shallow version only goes part of the way to the peak
      const tAt = s => { const u = (s * v.speed / D.period) % 1; if (v.depth >= 1) return u;
        const k = Math.floor(u * D.n), want = D.lo + (D.dv[k] - D.lo) * v.depth, half = k <= D.ip;
        let best = 0, bd = 1e9; for (let i = half ? 0 : D.ip; i <= (half ? D.ip : D.n - 1); i++) { const e = Math.abs(D.dv[i] - want); if (e < bd) { bd = e; best = i; } } return best / D.n; };
      E.paint(tg, W, H, id, { t: 0, view: 'side' }); if (!gear) for (const q of E._gl().gear) if (q.group) q.group.visible = false;
      for (let f = 0; f < dur * fps; f++) {
        const s = Math.max(0, f / fps - 0.5), t = tAt(s);
        E.paint(tg, W, H, id, { t, view: v.view || 'side', yaw: 0.7, pitch: 0.12, zoom: 1 });
        g.fillStyle = '#6b6f75'; g.fillRect(0, 0, W, H); g.drawImage(tmp, 0, 0);
        window.__ts += 1000 / fps;
        const r = window.__lm.detectForVideo(cv, window.__ts), info = ses.push(r.landmarks && r.landmarks[0], f / fps, W / H);
        if (!info.seen) lost++; else if (seen && f / fps >= 0.5) bins[Math.round(t * D.n) % D.n].push(info.angles);
      }
      for (const q of E._gl().gear) if (q.group) q.group.visible = true;
      const sm = ses.summary(), med = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
      const track = seen ? bins.map(l => Object.fromEntries(['knee', 'hip', 'elbow', 'shoulder', 'lean'].map(k => [k, Math.round(med(l.map(a => a[k])))]))) : null;
      return { reps: sm.reps, score: sm.score, top: sm.top.map(x => x.key + ' ' + x.reps + 'x: ' + x.text), lost, frames: Math.round(dur * fps), empty: bins.filter(l => !l.length).length,
        perRep: ses.reps.map(r => r.score + ' ' + r.checks.map(c => c.key + '=' + c.you + '/' + c.demo).join(' ')), track };
    }, { id, v, gear: !!process.env.FC_GEAR, seen: SEEN });
    results[id + ' ' + vn] = res;
    console.log(id, vn, 'reps', res.reps, 'score', res.score, 'lost', res.lost, '|', res.top.join(' ; '));
    if (SEEN) {
      // fill steps the detector missed from their neighbours, then save
      const tr = res.track; for (let i = 0; i < tr.length; i++) for (const k in tr[i]) if (!Number.isFinite(tr[i][k])) { let a = 1; while (a < tr.length && !Number.isFinite(tr[(i + a) % tr.length][k]) && !Number.isFinite(tr[(i - a + tr.length) % tr.length][k])) a++; const x = tr[(i + a) % tr.length][k], y = tr[(i - a + tr.length) % tr.length][k]; tr[i][k] = Number.isFinite(x) ? x : y; }
      if (res.lost > res.frames * 0.1) console.log('  WARNING: the detector lost the body on', res.lost, 'of', res.frames, 'frames; seen rep not saved'); else {
        const cur = JSON.parse(fs.readFileSync(REFF, 'utf8')); cur.exercises[id].seen = tr; fs.writeFileSync(REFF, JSON.stringify(cur));
        console.log('  seen rep saved (' + res.empty + ' empty steps filled)');
      }
    }
  }
  fs.mkdirSync('/tmp/form-check', { recursive: true }); fs.writeFileSync('/tmp/form-check/selftest.json', JSON.stringify(results, null, 1));
  await b.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
