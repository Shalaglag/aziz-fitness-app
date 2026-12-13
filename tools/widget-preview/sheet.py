"""Lays the widget PNGs out as one JPEG: one row per widget size, light on the left, dark on the right."""
import sys, os, re
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
rows = {}
for f in sorted(os.listdir(src)):
    m = re.match(r"(.+)-(light|dark)\.png$", f)
    if m: rows.setdefault(m.group(1), {})[m.group(2)] = Image.open(os.path.join(src, f)).convert("RGB")
order = sorted(rows, key=lambda k: (["nutrition", "compact", "water", "workout"].index(k.split("-")[0]), k))
scale = 0.5
cells = [[rows[k].get("light"), rows[k].get("dark")] for k in order]
w = int(max(sum(i.width for i in r if i) for r in cells) * scale) + 30
h = int(sum(max(i.height for i in r if i) for r in cells) * scale) + 10 * len(cells) + 10
sheet = Image.new("RGB", (w, h), (238, 235, 230)); y = 10
for r in cells:
    x = 10
    for i in r:
        if i: t = i.resize((int(i.width * scale), int(i.height * scale))); sheet.paste(t, (x, y)); x += t.width + 10
    y += int(max(i.height for i in r if i) * scale) + 10
sheet.save(out, quality=80)
