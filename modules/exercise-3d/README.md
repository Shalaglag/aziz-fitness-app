# exercise-3d: the shared real-time 3D body (phase 1)

One skinned body (MakeHuman CC0, Extreme build reshaped to Aziz's Baki mesh, 200k triangles, 68 bones with three per finger; look A "Studio", both locked by Aziz on Nov 1) drives every listed exercise from the motions already in `modules/exercise-anim` (`ExerciseAnim.sample` + `skeleton(p, BODY)`). Equipment comes from each motion's `props`. Muscles are coloured per vertex: primary red `#d9392c`, secondary amber `#f0a030`.

## In the app
- The Rotate view of an exercise card shows this body when the exercise is listed in `exercises.json`, otherwise the line mannequin. The Video view (clips) is unchanged.
- Phase 1 loaded `3d/body.glb` + `normal_A.png`; those now live in `modules/exercise-3d/phase1-body/` for `core()` and its tests (the app plays the recipe demos in `app/3d/rx/`). One WebGL renderer draws all cards, with soft shadows (PCFSoft, 1024 map).
- Look A (Studio): MeshStandardMaterial #c9ccd0, roughness 0.62 (0.48 on highlighted muscles), normal map `normal_A.png` (muscle grooves, scale 1, flipY false), RoomEnvironment light at envMapIntensity 0.35. Settings come from the model thread's `body-model/page` STYLES.A.
- It draws only while the card is on screen and playing (the card loop's IntersectionObserver), capped at 60 fps. There are no lower-detail versions: the app targets the S24 Ultra and newer (Aziz, Nov 1). Measured on the S24 Ultra: 120 fps steady with 200k, ~35%/h battery nonstop at 120 fps.
- While loading, or if WebGL fails, the card keeps drawing the line mannequin.

## Reviewed recipe demos (Nov 3, what the app shows)
The Rotate view plays the recipe demos Aziz reviewed (the project's recipe viewer: `engine.js`, `gear.js`, `gear_all.js`, `gymkit.js`, `recipes.json`, `gripcache.json`, its body). `python3 tools/exercise-3d/import_recipes.py [viewer dir] [--hold=id,id]` copies them into `app/3d/rx/` (three.js import pointed at `app/vendor/three-r160`, body decoded to `body.glb`, only the app's exercises: recipe key `mz-<app id>`, keyed by app id) and writes `recipes` ({app id: loop seconds}) and `recipesSource` (recipes md5, held ids) into `exercises.json`. Held back: chest-supported row machine (Aziz flagged a chest-supported row machine on Nov 3; the redo covered the T-bar one, so this one waits for his look). It keeps the line mannequin; ship it by re-running the import with `--hold=`. The other flagged machines (elliptical, chest-supported T-bar row machine, reverse hyper machine) were redone, passed review and are included. MoveKit-list recipes (`mk-…`) are not in the app's library, so they are not copied. `paint()` drives the recipe `Poser` with the card's loop phase and turns the recipe's own camera by the card drag; `dur(id)` gives the loop length the card plays at. The anim-based `core()` engine below is kept for its tests and tools but no longer drawn in the app.

## Speed (Dec 13 2026)
- Muscle areas: `app/3d/rx/masks.bin` holds the engine's `muscleMasks` (one byte per vertex per group, header `MZMK`), made by `node tools/exercise-3d/bake_masks.mjs` (`import_recipes.py` runs it). `decodeMasks(buf, verts)` refuses a file made for another body, and the engine then computes them as before.
- Built demos are kept in `gl.built` (8 most recent): equipment (hidden, not removed), `Poser`, framing points and the muscle colour array. Switching back costs about 1 ms; an evicted demo frees its geometry.
- `import_recipes.py` drops the body's unused `TANGENT` attribute (no normal map in the app). The phase-1 body for `core()` and its tests lives in `modules/exercise-3d/phase1-body/`, not in `app/`.

## Framing and straight views (polish, Nov 28 2026)
- Fit: `setRecipe` samples every bone at 8 phases of the rep plus the held bar (and its plate height). When any of those points would fall outside the card (7% margin), `paint` re-centres the camera on them and backs it out until they fit. It never zooms in, so a framing that already fits stays as reviewed. This applies to every view, including drags.
- Raised views: `exercises.json` `views` {id: {front|side: lift}} adds `lift` rad to the elevation of the Front / Side buttons where equipment hid the body. `node tools/exercise-3d/view_fix.js [id ...]` measures it (rays from the camera to head, chest, forearms and shins at 4 phases, lifts 0.15–0.6, kept only for a clear gain). Run it again after an import (`VIEW_SHARD=i/4 VIEW_PART=part_i.json` for 4 parallel parts, then `--merge part_*.json`; about 10 min).

## Common mistakes (Dec 13 2026)
`exercises.json` `mistakes` {app id: [{key, label, why, fix, status, show: {pose, cam}, patch}]}: a mistake is `patch` (only `base` / `poses`) deep-merged over the good recipe (objects merge, arrays and numbers replace), so equipment, grips, tempo and camera stay the same and the two reps play in step. `paint` with `st.mx = key` splits the card: good form left, mistake right, both framed on the same points; view `'mx'` uses `show.cam`. The card (modules/exercise-anim) shows a Mistake button that steps through them and a list in the full-screen view. Source: the project's `recipes/mistakes/mistakes.json`, copied by `import_recipes.py` (`--mistakes=path`). All `preview`; only Aziz marks anything approved.

## Viewer controls (Dec 13 2026)
- `st.muscles === false` hides the red / amber; otherwise the colours glow up to 32% brighter over each `move` segment of the recipe tempo (`pulseAt`).
- `st.mirror` draws the frame flipped left-right. `st.view` 'top' looks down from the reviewed camera's side.
- `exercises.json` `best` {id: front|side|top}: starting view, measured by `node tools/exercise-3d/best_view.js` (renders 4 views x 4 moments with muscles on and off, counts changed pixels, red double; another view must beat 3D by 25%, Top by 80%). Shards: `BEST_SHARD=i/4 BEST_PART=p_i.json`, then `--merge p_*.json`. Re-run after an import.

## Rep tempo guide (Dec 13 2026)
`exercises.json` `tempo` {id: one letter per recipe tempo segment | 'static'}: `u` work (the lift / pull / press), `d` slow return, `h` pause, `m` move (alternating sides, swings, combined moves). `tempo(id)` joins neighbours of one kind and returns `{segs: [{k, d}], total}` (null before load or for continuous cardio, `{static: true}` for planks and hangs). The card (modules/exercise-anim) draws it as a strip under the demo. Made by `node tools/exercise-3d/tempo_guide.cjs [--print]` (Playwright Chromium, ~15 s): the recipe's own timing first (every reviewed demo lifts faster than it lowers), then measured cable length, load, body and feet height when the strokes take the same time; per-id lists at the top of the tool for alternating moves, holds and cardio. Run it again after an import.

## TalktoFit demos (Dec 27 2026)
Aziz asked to use the open TalktoFit library (github.com/cihataykas/talktofit-3d-exercises, MIT; gym machines from gym3d, MIT; both licences ship in `app/vendor/talktofit/`) for every exercise it has. `exercises.json` `ttf` {app id: {c: TalktoFit id, n: its name, s: loop seconds, m: [[form key, label, body region]], mu: [[muscle, share]]}} and `ttfSource` are written by `python3 -I tools/exercise-3d/import_talktofit.py <talktofit checkout> <match.csv> [--extra=app_id,talktofit_id csv]`, which rebuilds `app/3d/ttf/` (male clips, their rigs, equipment, skin). match.csv rows with `use=yes` switch an existing exercise; `--extra` adds the exercises the library took from TalktoFit (`modules/workout-logger/talktofit-map.json` `added`).
- `paint` plays a listed exercise with TalktoFit's reader and skinning code (`app/vendor/talktofit/asset.js`, `skin.js`, `paint.js`, unchanged apart from the three.js path) in its own renderer, their look (skin texture, muscles tinted red by share). Clips are fetched on first paint (8 kept); the card repaints on the `exercise3d:ready` window event. Views: 3D = the clip's camera, Front / Side / Top as for recipes, drag offsets, zoom, mirror. `st.mx` = a form key: good form left with a green mark on the region, the mistake right with a red one; the `tempo` mistake without its own timing plays at double speed. `mistakes(id)`, `dur(id)`, `muscles(id)` and `talktofit(id)` read the map; `tempo(id)` is null for these (no tempo plan).
- Exercises with no hand-made motion in modules/exercise-anim get a card from `ExerciseAnim.addTTF()` (name from the map, a standing line figure while the clip loads).
- Everything else (the recipe demos, their mistakes, views, best view, tempo) is unchanged and still used by the exercises not in `ttf`.

## API (`window.Exercise3D`)
- `mistakes(id)` (list, [] when none), `has(id)`, `ids()`, `info(id)`, `status()` ('idle' | 'loading' | 'ready' | 'failed'), `load()` (Promise).
- `tempo(id)` (rep tempo guide, see above), `muscles(id)` ({primary, secondary} plain names, after load), `best(id)` (starting view), `labels`, `pulseAt(tempo, t)`.
- `paint(ctx, w, h, id, st)`: renders exercise `id` at `st.t` (0..1), `st.yaw`, `st.pitch`, `st.zoom` into a 2D canvas context. Returns false while not ready.
- `core(THREE, gltf, meta, opts)`: the engine without the app (used by the preview page and the tests). It returns `setExercise(id)`, `pose(t01)`, `contacts()`, `solveGrip(side, r)`, `setMuscles(primary, secondary)`, `scene`, `skinned`. opts: `data`, `gripAt` (0.7), `gripDiag` (0.3 rad), `primary`, `secondary`, `bodyColor`.

## exercises.json
`exercises.<id>`: `status` (always `preview` until Aziz reviews it; only Aziz marks anything approved), `gripType` (`overhand` | `underhand` | `neutral`, or `grip: {L, R}`), `handleRadius` (m, from the gym kit), `primary` / `secondary` (ids from the 37-muscle vocabulary; `@L` / `@R` limits a muscle to one side), `kit`, optional `cam: {yaw, pitch}` for the starting view, optional `gripDiag` (rad, how diagonally the handle crosses the palm, default 0.3) and `gripAt` (0..1 from wrist to knuckles, default 0.7).

## How it holds things
- Grip solver, once per handle radius: the palm sits 3 mm off the handle, the fingers close all joints together (MCP:PIP:DIP 0.8:1:0.7) until they touch, then PIP/DIP close alone; the thumb is solved by a search on opposition and curl. The handle runs 0.3 rad across the palm.
- The hand picks overhand, underhand or neutral the same way the checker defines them. One-hand handles (D-handle, dumbbell) turn with the hand so the forearm twist stays within 80 deg, and a D-handle's ring follows the cable. The elbow swings out (humeral rotation) when the forearm would need an impossible twist, and the upper arm is kept outside the chest.
- Pads (bench, seat) are found in the props: the pelvis is moved so the back or seat sits about 4 mm into the pad. Feet IK to the floor.

## Body files
`tools/exercise-3d/bake_body.py in.glb body_meta.json regions.png out.glb out_meta.json muscle-vocabulary.csv` turns `body-model/out200/body_extreme.glb` (shared project files) into `app/3d/body.glb`: eyes merged into one primitive, `regions.png` baked into a `_MUSCLE` vertex attribute (r = vocabulary index + 1, g = membership, b = eye, a = left side), int8 normals and tangents, uint16 UVs (6.2 MB). Copy `out200/normal_A.png` to `app/3d/` with it (normal maps belong to their mesh). `paint_muscles.py` is the older rule-based painter for the 72k body.

## Quality checks
Run the project's demo checker (`demo-qa`, see its README) against the preview page. Checker jobs for the listed exercises are in `qa-jobs/` (`node checker.mjs --recipes modules/exercise-3d/qa-jobs --viewer <preview page>`). As of Nov 1 all four pass on the Baki body. The Bayesian curl job allows the cable to rest up to 6 mm on the working forearm and hand (`allowTouch`), because in that exercise the cable runs along the arm; cables carry the qaId `cable.line<i>`.

## Tests
`node --test modules/exercise-3d/exercise-3d.test.mjs`: data (every entry preview, known muscles, motion exists), body meta (200k, skeleton), and the engine posing every exercise in node with three.js, fingers wrapping a 16 mm handle.
