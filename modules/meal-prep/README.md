# Meal prep (modules/meal-prep)

Cook a saved recipe once and spread its portions over the coming days (Aziz, Dec 13 2026 round 2, idea 6).
Food › "Meal prep" fold, under the Grocery list.

- Pick recipe, portions (default = its servings, max 14), meal slot, start day, 1 or 2 per day, skip Fridays (default on).
- **Plan** adds one planned (unticked) row per portion: `src {kind:"recipe", id:"recipe:<id>"}`, `prep:<batch id>`.
  Undo in the toast removes that batch's rows. The Grocery list sees the ingredients like any planned food.
- Nothing is marked eaten; the 2,000 kcal target is never changed.

API: `SLOTS`, `dates(start, portions, {skipFri, perDay})`, `rows(rc, per, {slot, uid, prepId})`,
`apply(days, rc, per, form, uid)` → `{changed, count, first, last, prepId}`, `html(recipes, form, {today, perServing})`, `css`.
Shell: fold `mprep`, `mpForm()`, action `mpGo`, change listener on the `mp*` fields. Tests: `node --test modules/meal-prep/meal-prep.test.js`.
