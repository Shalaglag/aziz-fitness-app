# SuggestWhy: "Why this?" for Mizan's suggestions

Adds a collapsible **Why this?** row under suggestions the app already makes, listing the logged data
and the rule behind it, plus accept/ignore. It never decides anything itself: each explainer takes
the result an existing module computed. No network, no AI, no target changes.

Global `SuggestWhy` (UMD, also `require`-able). API and explainers are listed at the top of
`suggest-why.js`.

| Suggestion | Source result | Accept | Ignore |
|---|---|---|---|
| Lighter week | `EffortDeload.analyze` | Start lighter week (existing) | Not now (existing) |
| Try X / Beat last time | workout-logger `progressionInfo` (Why rendered by the logger) | Use (fills empty, unfinished sets) | Ignore (this workout) |
| Go lighter after a break | `BreakRamp.plan` | weights shown (existing) | Ignore today |
| Went over today | `BudgetRecovery.plan` | Walk / Spread (existing) | Let it go (existing) |
| Protein gap | `ProteinGap.suggest` | Add to this day (existing) | Ignore today |
| Plan re-check | `PlanCheck.recheck` | Use N kcal (existing) | Keep / Ask in a week (existing) |
| Early diet break | `DietBreak.build().early` | Start break today (existing) | – (card also shows the schedule) |
| Recovery warnings | `RecoveryFatigue.fatigue().warnings` (evidence already shown) | – | Ignore for a week |

Not covered on purpose: the AI coach (no extra paid calls), the exercise swap (replacement chooser
owns it), the meal picker and Help me choose (answers to a question the person asked), Next week's
sets and the reverse diet (they already show their per-row reason / weekly checks).

Ignore state: `prefs/main.suggestIgnore = {key: "YYYY-MM-DD"}` (last day hidden; expired keys are
dropped on the next write). Keys include the evidence, so changed data shows the suggestion again.

Tests: `node --test modules/suggest-why/suggest-why.test.js` (fed with the real modules' results);
whole-app checks in `tests/app-phone.test.js` (protein gap Ignore, workout hint Use/Ignore).
