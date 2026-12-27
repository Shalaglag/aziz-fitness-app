#!/usr/bin/env python3
"""Copy TalktoFit demos into the app (Dec 27 2026).

    python3 -I tools/exercise-3d/import_talktofit.py <talktofit checkout> <match.csv> [--extra=more.csv]

match.csv: one row per app exercise with columns mizan_id, talktofit_id, use ("yes" = play the TalktoFit clip).
--extra: more rows (app_id,talktofit_id) for exercises added to the library from TalktoFit; every row is used.

Writes app/3d/ttf/ (male clips, the rigs, equipment and skin they need; the folder is rebuilt each run) and the
`ttf` map + `ttfSource` in modules/exercise-3d/exercises.json. Licences: app/vendor/talktofit/LICENSE-*.txt.
"""
import csv, json, os, shutil, struct, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
args = [a for a in sys.argv[1:] if not a.startswith('--')]
opts = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
if len(args) != 2:
    sys.exit(__doc__)
SRC, MATCH = args
DATA = os.path.join(SRC, 'data')
OUT = os.path.join(REPO, 'app/3d/ttf')
EX = os.path.join(REPO, 'modules/exercise-3d/exercises.json')

catalog = {c['id']: c for c in json.load(open(os.path.join(DATA, 'catalog.json'), encoding='utf-8'))}
pairs = {}
for r in csv.DictReader(open(MATCH, encoding='utf-8')):
    if r.get('use', '').strip().lower() == 'yes' and r.get('talktofit_id'):
        pairs[r['mizan_id']] = r['talktofit_id']
if opts.get('extra'):
    for r in csv.reader(open(opts['extra'], encoding='utf-8')):
        if len(r) >= 2 and r[0] and r[1] and r[0] != 'app_id':
            pairs[r[0].strip()] = r[1].strip()
missing = sorted(t for t in pairs.values() if t not in catalog)
if missing:
    sys.exit('not in the TalktoFit catalog: ' + ', '.join(missing))


def header(path):
    with open(path, 'rb') as f:
        b = f.read(16)
        start = struct.unpack('<I', b[4:8])[0]
        f.seek(8)
        return json.loads(f.read(start - 8))


shutil.rmtree(OUT, ignore_errors=True)
for d in ('clips', 'rigs', 'equipment', 'skins'):
    os.makedirs(os.path.join(OUT, d))
shared, ttf = set(), {}
for app_id, tid in sorted(pairs.items()):
    clip = os.path.join(DATA, 'clips', tid + '-male.bin')
    h = header(clip)
    shutil.copyfile(clip, os.path.join(OUT, 'clips', tid + '-male.bin'))
    shared.add(('rigs', h['rig']))
    for n in [h.get('prop'), h.get('stationary')] + [p[0] for p in h.get('pieces', [])] + (h.get('rigid') or []):
        if n:
            shared.add(('equipment', n))
    c = catalog[tid]
    ttf[app_id] = {
        'c': tid,
        'n': c['name'],
        's': round(c['frames'] / c['fps'], 3),
        'm': [[m['id'], m['label'], m['region']] for m in c.get('mistakes', [])],
        'mu': [[m['name'], m['share']] for m in c.get('muscles', [])],
    }
for d, n in sorted(shared):
    for ext in ('.json', '.bin'):
        shutil.copyfile(os.path.join(DATA, d, n + ext), os.path.join(OUT, d, n + ext))
shutil.copyfile(os.path.join(DATA, 'skins', 'male.jpg'), os.path.join(OUT, 'skins', 'male.jpg'))

try:
    commit = subprocess.check_output(['git', '-C', SRC, 'rev-parse', 'HEAD'], text=True).strip()
except Exception:
    commit = ''
ex = json.load(open(EX, encoding='utf-8'))
ex['ttf'] = ttf
ex['ttfSource'] = {'repo': 'github.com/cihataykas/talktofit-3d-exercises', 'commit': commit, 'count': len(ttf), 'body': 'male'}
open(EX, 'w', encoding='utf-8').write(json.dumps(ex, indent=1, ensure_ascii=False) + '\n')
size = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(OUT) for f in fs)
print(f'{len(ttf)} exercises, {len(shared)} shared files, {size / 1e6:.1f} MB in app/3d/ttf')
