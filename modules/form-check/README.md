# form-check: camera "you vs demo" check (test)

The phone camera follows your joints with on-device pose detection and compares each rep with the exercise's 3D demo.
Started Dec 13 2026 as a prototype (Aziz's "do all" feature list, idea 10). Off until switched on.

## Using it
- Settings > Workout > **Camera form check** > switch on. The 3D demo (Rotate view) of each listed exercise then shows a 📷 button.
- The button opens a full-screen check: the camera picture with your skeleton drawn on it (green = like the demo, red =
  off), the demo body in the corner **at the same point of the rep as you** (it follows you), a rep counter, a live cue,
  and after each rep a score out of 100 with what to fix. **Finish** shows the set summary. **Use a video** checks a
  video from the phone instead of the live camera. **Switch camera** flips front / back.
- Stand the phone side-on to you (like the demo's Side view): the check reads angles from the side nearest the camera.

## Privacy
Pose detection runs inside the app (MediaPipe Pose Landmarker, `app/vendor/mediapipe-1.4.0/`: wasm and the "full" model
are bundled, nothing is downloaded). Camera frames are never recorded, saved or sent; nothing is stored except the on/off
switch (`localStorage` `mizan.formCheck`). The CAMERA permission already existed (barcode and photo scanning).

## What it checks
`exercises.json` maps app ids to a template; `reference.json` holds the demo's angles at 60 steps of one rep.
- **squat** (bodyweight, barbell, goblet): depth (knee bend at the bottom), chest lean at the bottom, hips sitting back,
  lowering speed.
- **curl** (dumbbell, barbell, hammer): curl height, full straightening at the bottom, elbows staying by the sides,
  body swing, lowering speed.
Angles are flexion in degrees (0 = straight). A rep starts when the drive angle (knee or elbow) passes 30% of the demo's
range and ends back under 15% (or when it turns after coming back at least 45%, for reps that never fully return). Each
check scores 0..1 against its leeway (`tol`), the rep score is their mean x 100.

## API (`window.FormCheck`)
- `enabled()`, `setEnabled(on)`, `offer(id)` (switch on and the id is listed), `has(id)`, `ids()`.
- `session(id, {frame})` -> `push(landmarks, tSeconds, aspect)` returns `{seen, side, phase, live, cue, angles}`;
  `.reps` (each `{score, checks, fixes}`); `summary()` -> `{reps, score, top}`. Pure logic, no DOM: tested in node.
- `joints(src, frame, aspect)`, `angles(j, side)`, `demo(id)` (the reference rep with drive range, peak, lowering time).
- `open(id)`, `close()`, `loadPose()`, `settingsHtml()` (the Settings page body).

## Tools
- `node tools/form-check/make-reference.mjs`: rebuilds `reference.json` from `app/3d/rx` (run after a recipe import;
  the test fails when a demo's loop length no longer matches).
- `node tools/form-check/selftest.cjs [id ...]`: renders the demo body as a 30 fps video, runs the real MediaPipe on it
  and scores it: the demo should pass, a shallow version and a rushed version should be caught. `FC_VIEWS=side,front,3d`
  compares camera angles (side view read best; the detector's own depth guess was off by up to 30° on the far leg).

## Limits (prototype)
- One camera from the side cannot see left/right balance; a front-view mode could add it.
- The demo's standing position keeps the knees bent about 24°, so the check does not judge lockout at the top.
- Tested on rendered demo video, not yet on a real person: tolerances may need tuning after Aziz's first sessions.
