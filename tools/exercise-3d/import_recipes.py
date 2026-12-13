#!/usr/bin/env python3
"""Copy the reviewed recipe demos into the app.
Usage: python3 tools/exercise-3d/import_recipes.py [viewer_dir] [--hold=id,id,...] [--mistakes=path]
viewer_dir (default /mnt/project-files/recipes/all/viewer) is the reviewed demo viewer: engine.js, gear.js, gear_all.js,
gymkit.js, recipes.json, gripcache.json, body.glb.b64.txt, body_meta.json.
Writes app/3d/rx/ (modules with their three.js import pointed at app/vendor/three-r160, body.glb, body_meta.json,
gripcache.json, recipes.json with only the app's exercises keyed by app id) and the `recipes` map {app id: loop seconds}
in modules/exercise-3d/exercises.json. Exercises in HOLD (being redone after review) are left out and keep their old view.
--mistakes (default /mnt/project-files/recipes/mistakes/mistakes.json, skipped if missing) adds the common-mistake
variants (patches over the good-form recipe) as `mistakes` {app id: [...]} for the exercises that ship."""
import base64, hashlib, json, os, re, struct, subprocess, sys


def drop_attributes(glb, names=('TANGENT',)):
    """Return the GLB without the named vertex attributes (the app's body material has no normal map, so tangents
    were 1.7 MB the phone loaded for nothing). Vertex order and every other attribute stay byte-identical."""
    magic, ver, _ = struct.unpack_from('<4sII', glb, 0); assert magic == b'glTF' and ver == 2
    jl, = struct.unpack_from('<I', glb, 12); doc = json.loads(glb[20:20 + jl]); off = 20 + jl
    bl, = struct.unpack_from('<I', glb, off); binc = glb[off + 8: off + 8 + bl]
    for m in doc['meshes']:
        for pr in m['primitives']:
            for n in names: pr['attributes'].pop(n, None)
    used = set()
    for m in doc['meshes']:
        for pr in m['primitives']:
            used.update(pr['attributes'].values())
            if 'indices' in pr: used.add(pr['indices'])
            for t in pr.get('targets', []): used.update(t.values())
    for sk in doc.get('skins', []):
        if 'inverseBindMatrices' in sk: used.add(sk['inverseBindMatrices'])
    for an in doc.get('animations', []):
        for sm in an['samplers']: used.update([sm['input'], sm['output']])
    amap = {}; acc = []
    for i, a in enumerate(doc['accessors']):
        if i in used: amap[i] = len(acc); acc.append(a)
    vmap = {}; views = []; out = bytearray()
    for a in acc:
        v = a['bufferView']
        if v not in vmap:
            bv = dict(doc['bufferViews'][v]); data = binc[bv.get('byteOffset', 0): bv.get('byteOffset', 0) + bv['byteLength']]
            while len(out) % 4: out.append(0)
            bv['byteOffset'] = len(out); out += data; vmap[v] = len(views); views.append(bv)
        a['bufferView'] = vmap[v]
    for im in doc.get('images', []):
        if 'bufferView' in im:
            v = im['bufferView']; bv = dict(doc['bufferViews'][v]); data = binc[bv.get('byteOffset', 0): bv.get('byteOffset', 0) + bv['byteLength']]
            while len(out) % 4: out.append(0)
            bv['byteOffset'] = len(out); out += data; im['bufferView'] = len(views); views.append(bv)
    while len(out) % 4: out.append(0)
    doc['accessors'] = acc; doc['bufferViews'] = views; doc['buffers'] = [{'byteLength': len(out)}]
    for m in doc['meshes']:
        for pr in m['primitives']:
            pr['attributes'] = {k: amap[v] for k, v in pr['attributes'].items()}
            if 'indices' in pr: pr['indices'] = amap[pr['indices']]
            if 'targets' in pr: pr['targets'] = [{k: amap[v] for k, v in t.items()} for t in pr['targets']]
    for sk in doc.get('skins', []):
        if 'inverseBindMatrices' in sk: sk['inverseBindMatrices'] = amap[sk['inverseBindMatrices']]
    for an in doc.get('animations', []):
        for sm in an['samplers']: sm['input'] = amap[sm['input']]; sm['output'] = amap[sm['output']]
    js = json.dumps(doc, separators=(',', ':')).encode()
    while len(js) % 4: js += b' '
    total = 12 + 8 + len(js) + 8 + len(out)
    return struct.pack('<4sII', b'glTF', 2, total) + struct.pack('<I4s', len(js), b'JSON') + js + struct.pack('<I4s', len(out), b'BIN\0') + bytes(out)

ROOT = os.path.normpath(os.path.join(os.path.dirname(__file__), '..', '..'))
args = [a for a in sys.argv[1:] if not a.startswith('--')]
SRC = args[0] if args else '/mnt/project-files/recipes/all/viewer'
HOLD = {'elliptical', 'chest-supported-t-bar-row-machine', 'chest-supported-row-machine', 'reverse-hyper-machine'}   # Aziz, Nov 3: redo before shipping
MISTAKES = '/mnt/project-files/recipes/mistakes/mistakes.json'
for a in sys.argv[1:]:
    if a.startswith('--hold='): HOLD = {x for x in a[7:].split(',') if x}
    if a.startswith('--mistakes='): MISTAKES = a[11:]
OUT = os.path.join(ROOT, 'app', '3d', 'rx'); os.makedirs(OUT, exist_ok=True)
THREE = "'../../vendor/three-r160/three.module.min.js'"

for f in ['engine.js', 'gear.js', 'gear_all.js', 'gymkit.js']:
    s = open(os.path.join(SRC, f), encoding='utf-8').read()
    s, n = re.subn(r"from 'three';", 'from ' + THREE + ';', s)
    assert n == 1, f + ': expected one three import'
    assert "from 'three/" not in s, f + ': addon imports are not vendored'
    open(os.path.join(OUT, f), 'w', encoding='utf-8').write(s)

with open(os.path.join(SRC, 'body.glb.b64.txt')) as fh: glb = base64.b64decode(fh.read().strip())
glb = drop_attributes(glb)
open(os.path.join(OUT, 'body.glb'), 'wb').write(glb)
for f in ['body_meta.json', 'gripcache.json']:
    open(os.path.join(OUT, f), 'w').write(json.dumps(json.load(open(os.path.join(SRC, f))), separators=(',', ':')))

recipes = json.load(open(os.path.join(SRC, 'recipes.json'), encoding='utf-8'))
app = {}
for r in recipes:
    if not r['key'].startswith('mz-'): continue   # MoveKit-list exercises are not in the app's library yet
    aid = r['key'][3:]
    if aid in HOLD: continue
    r = dict(r, id=aid); r.pop('check', None)
    app[aid] = r
open(os.path.join(OUT, 'recipes.json'), 'w', encoding='utf-8').write(json.dumps(app, ensure_ascii=False, separators=(',', ':')))

period = lambda r: round(sum(t[1] for t in r['tempo']), 3)
p = os.path.join(ROOT, 'modules', 'exercise-3d', 'exercises.json'); d = json.load(open(p, encoding='utf-8'))
d['recipes'] = {k: period(r) for k, r in sorted(app.items())}
d['recipesSource'] = {'recipes_md5': hashlib.md5(open(os.path.join(SRC, 'recipes.json'), 'rb').read()).hexdigest()[:8], 'held': sorted(HOLD)}
if os.path.exists(MISTAKES):
    mx = json.load(open(MISTAKES, encoding='utf-8'))['exercises']
    keep = ('key', 'label', 'why', 'fix', 'status', 'show', 'patch')
    d['mistakes'] = {k: [{f: m[f] for f in keep if f in m} for m in v] for k, v in sorted(mx.items()) if k in app}
    d['recipesSource']['mistakes_md5'] = hashlib.md5(open(MISTAKES, 'rb').read()).hexdigest()[:8]
    print(f"mistakes: {sum(len(v) for v in d['mistakes'].values())} for {len(d['mistakes'])} exercises")
open(p, 'w', encoding='utf-8').write(json.dumps(d, indent=1, ensure_ascii=False) + '\n')
print(f'{len(app)} app exercises, held {sorted(HOLD)}, body {len(glb)/1e6:.1f} MB')
subprocess.run(['node', os.path.join(ROOT, 'tools', 'exercise-3d', 'bake_masks.mjs')], check=True)   # masks.bin for this body
