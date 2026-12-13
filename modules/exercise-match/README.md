# exercise-match: same-muscle swaps and the matched warm-up (Dec 13 2026)

Owned by the Mizan exercise animation project. Plain JS, no network. Exposes `window.ExerciseMatch`.

## Data
`exercise-match.json` (inlined as `window.EXERCISE_MATCH`): `{app id: [primary[], secondary[], equipment kind, family]}` for the 318 app exercises: muscles from the app's 3D recipes (`app/3d/rx/recipes.json`, what the demo colours), else the project's exercise research (`/mnt/project-files/exercise-research/exercise-muscles.csv`, rows with a `mizan_id`). Muscles are the 37-id vocabulary used by `exercises.json`. Equipment kind comes from the name (Barbell, Dumbbell, Cable, Machine, Smith machine, Plate-loaded, Plate, Kettlebell, Bodyweight, Cardio). Re-run after an import. Rebuild: `python3 -I tools/exercise-match/build_muscles.py [csv] [recipes.json]`.

## API
- `score(a, b)`: 0..1 cosine of the muscle vectors (main muscle 2, helping 1).
- `similar(id, {limit 4, min 0.8, has(id), name(id)})` → `[{id, match %, equip, same}]`: one per equipment kind, other equipment first, same movement family and shared name words break ties. Never a hip hinge (`ExerciseSwap.isAvoided`). The 3D demo full view shows these (`exercise-anim`).
- `groups(ids)`: share of the day's muscle work per group (legs, push, shoulders, pull, core).
- `warmup(ids, {has, weighted})` → `{groups, minutes, cardio, moves, ramp}`: easy cardio for the top group, 2–3 light moves with demos for the top one or two groups (`WARM`), ramp-up sets for the first weighted lift. No hinges in `WARM`.
- `warmupHtml(ids, {anim, name, weighted})`: the closed `<details class="wu">` card with small 3D demos; open/closed survives re-renders. workout-logger `warmHtml()` shows it at the top of a live workout until the first set is ticked.

## Tests
`node --test modules/exercise-match/exercise-match.test.js` (also checks the tempo guide data in `exercises.json`).
