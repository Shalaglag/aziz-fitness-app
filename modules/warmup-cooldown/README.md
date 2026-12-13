# Warm-up and cool-down (modules/warmup-cooldown)

A short guided routine picked for the muscles of today's workout (Aziz, Dec 13 2026 round 2, idea 8).
Train › "Warm-up and cool-down" fold.

- Parts come from the active workout (`lb_active`), else today's template; each exercise's `part` via `S.docs.lb_exercises`
  or `WorkoutLogger.library`. Warm-up ≈ 5 min (general + moves for those areas), cool-down ≈ 5 min of stretches.
- Timer per move with Skip / Pause; it is computed from `state.startedAt` and `skipMs`, so it survives re-renders.
  The shell ticks once a second only while a routine runs.

API: `plan(parts, mode)`, `areas`, `html(parts, state)`, `handle(el, state, parts)`, `tick(root, state, parts)`, `css`.
Tests: `node --test modules/warmup-cooldown/warmup-cooldown.test.js`.
