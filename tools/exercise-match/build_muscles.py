#!/usr/bin/env python3
"""Build modules/exercise-match/exercise-match.json from the animation project's exercise research.

usage: python3 -I tools/exercise-match/build_muscles.py [research csv] [app recipes.json]

The app's own 3D recipes (app/3d/rx/recipes.json `muscles`, what the demo colours) win; research rows fill in the
exercises without a demo and the movement family.

One row per app exercise (research rows with a mizan_id): [primary muscles, secondary muscles, equipment kind, family].
Muscles are ids from the 37-muscle vocabulary (same as exercises.json). Equipment kind comes from the exercise name,
because the research 'equipment' column mixes grips and stances ("Wide Grip, Cable"). Family is the research
movement template before its first '_' (bench, squat, row, curl...), used to prefer like-for-like swaps.
"""
import csv, json, os, re, sys

EQ = [(r'smith', 'Smith machine'), (r'plate[- ]?loaded|\(plate\)|plate\)', 'Plate-loaded'), (r'kettlebell', 'Kettlebell'),
      (r'barbell|ez[- ]?bar|trap bar|t-bar|landmine', 'Barbell'), (r'dumbbell', 'Dumbbell'),
      (r'cable|rope|v-bar|straight bar|reverse grip\)|pulldown|crossover|pallof|face pull|woodchop', 'Cable'),
      (r'machine|pec deck|leg press|hack squat|belt squat|pendulum|assisted', 'Machine')]
CARDIO_RE = r'bike|treadmill|elliptical|rowing|ski erg|stair|running|walking|cycling|swimming|jump rope|burpee'


FIX = {'meadows-row': 'Barbell', 'lying-leg-curl-single-leg': 'Machine', 'seated-leg-curl-single-leg': 'Machine',
       'front-raise-plate': 'Plate', 'svend-press-plate': 'Plate', 'walking-lunge-dumbbell': 'Dumbbell', 'farmer-s-walk': 'Dumbbell'}


def eq_of(aid, name, cat):
    n = name.lower()
    if aid in FIX:
        return FIX[aid]
    if cat == 'cardio' or re.search(CARDIO_RE, n):
        return 'Cardio'
    if re.search(r'machine', n) and not re.search(r'smith|plate', n):
        return 'Machine'
    for pat, kind in EQ:
        if re.search(pat, n):
            return kind
    return 'Bodyweight'


def main(src, rx_path):
    out = {}
    for r in csv.DictReader(open(src, encoding='utf-8')):
        aid = r['mizan_id']
        if not aid:
            continue
        p = [m for m in r['primary'].split(';') if m]
        s = [m for m in r['secondary'].split(';') if m and m not in p]
        out[aid] = [p, s, eq_of(aid, r['name'], r['category']), (r['movement_template'] or '').split('_')[0]]
    rx = json.load(open(rx_path, encoding='utf-8')) if os.path.exists(rx_path) else {}
    for aid, r in rx.items():
        mu = r.get('muscles') or {}
        p = [m for m in mu.get('primary', []) if m]
        s = [m for m in mu.get('secondary', []) if m and m not in p]
        if not p:
            continue
        cat = 'cardio' if (aid in out and out[aid][2] == 'Cardio') else ''
        fam = out[aid][3] if aid in out else 'T' + str(r.get('template', '')).lstrip('T')
        out[aid] = [p, s, out[aid][2] if aid in out else eq_of(aid, r.get('name', aid), cat), fam]
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..')
    dst = os.path.join(root, 'modules/exercise-match/exercise-match.json')
    body = ',\n'.join('  ' + json.dumps(k) + ': ' + json.dumps(out[k], separators=(',', ':')) for k in sorted(out))
    open(dst, 'w', encoding='utf-8').write('{\n' + body + '\n}\n')
    print(len(out), 'exercises ->', dst)


if __name__ == '__main__':
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..')
    main(sys.argv[1] if len(sys.argv) > 1 else '/mnt/project-files/exercise-research/exercise-muscles.csv',
         sys.argv[2] if len(sys.argv) > 2 else os.path.join(here, 'app/3d/rx/recipes.json'))
