// Coaching tools (worker/src/coach.js): nutrition, cardio, strength, recipes, restaurant meals, supplements,
// measurements, weekly review, meal suggestions.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { toolList, runTool, COACH_TOOLS } from "../src/account.js";
import { SUPPS, recipeNumbers } from "../src/coach.js";
const require = createRequire(import.meta.url);

function fakeStore(seed) {
  const cols = JSON.parse(JSON.stringify(seed || {})); let tick = 0; const times = {};
  const k = (c, id) => c + "/" + id;
  const doc = (c, id) => cols[c] && cols[c][id] !== undefined ? { data: JSON.parse(JSON.stringify(cols[c][id])), updateTime: times[k(c, id)] || "t0", id } : null;
  const cond = (c, id, o) => !(o && o.updateTime && (times[k(c, id)] || "t0") !== o.updateTime) && !(o && o.mustNotExist && cols[c] && cols[c][id] !== undefined);
  return { cols, writes: 0,
    async get(c, id) { return doc(c, id); },
    async list(c) { return Object.keys(cols[c] || {}).sort().map(id => doc(c, id)); },
    async query(c, { field, from, to, limit, desc }) {
      let d = Object.keys(cols[c] || {}).map(id => doc(c, id));
      const v = x => !field || field === "__name__" ? x.id : x.data[field];
      d = d.filter(x => (from == null || v(x) >= from) && (to == null || v(x) <= to)).sort((a, b) => v(a) < v(b) ? -1 : 1);
      if (desc !== false) d.reverse();
      return d.slice(0, limit || 50);
    },
    async set(c, id, data, o) { if (!cond(c, id, o)) return false; (cols[c] = cols[c] || {})[id] = JSON.parse(JSON.stringify(data)); times[k(c, id)] = "t" + (++tick); this.writes++; return true; },
    async merge(c, id, fields, o) { if (!cond(c, id, o) || !cols[c] || cols[c][id] === undefined) return false; Object.assign(cols[c][id], JSON.parse(JSON.stringify(fields))); times[k(c, id)] = "t" + (++tick); this.writes++; return true; },
    async remove(c, id, o) { if (!cond(c, id, o)) return false; if (cols[c]) delete cols[c][id]; this.writes++; return true; } };
}
const TODAY = "2026-12-08", NOW = Date.parse("2026-12-08T09:00:00Z");
const ctx = { now: NOW, tz: "Asia/Kuwait" };
const run = (s, name, args, extra) => runTool(s, name, args, Object.assign({}, ctx, extra));
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const food = (kcal, p = 165) => [{ id: "a", name: "Chicken rice bowl", slot: "Meal 1", kcal: kcal * 0.6, p: p * 0.6, c: 110, f: 28, eaten: true }, { id: "b", name: "Adonis bar", slot: "Snack", kcal: kcal * 0.4, p: p * 0.4, c: 60, f: 22, eaten: true }];

function account() {
  const s = { days: {}, weights: {}, activity: {}, lb_workouts: {}, cardio: {}, markers: {}, meals: {}, recipes: {}, barcodes: {}, workouts: {}, lb_exercises: {}, lb_meta: {},
    prefs: { main: { stepGoal: 10000, profile: { cutKcal: 2000, start: "2026-10-25", startKg: 92 }, goalSetup: { at: "2026-10-25T00:00:00Z", answers: { sex: "male", age: 30, heightCm: 180, kg: 92, waistCm: 96, waistAt: "2026-10-25" } }, suppPlan: { creatine: { dose: "3 g" } } } } };
  for (let i = 44; i >= 0; i--) {
    const d = addDays(TODAY, -i);
    s.weights[d] = { date: d, kg: Math.round((91 - (44 - i) * 0.5 / 7) * 100) / 100 };
    s.days[d] = { date: d, food: i === 3 ? [{ id: "x", name: "Coffee", kcal: 60, p: 2, c: 5, f: 3, eaten: true }] : i === 5 ? [{ id: "y", name: "Plan", kcal: 900, p: 60, eaten: false }] : i === 9 ? [] : food(2000), steps: { count: 9000 }, sleep: 7.2, supps: { creatine: true, d3: i % 2 === 0, omega: true, mag: true } };
    s.activity[d] = { date: d, steps: 9000, activeKcal: 500, totalKcal: 2650 };
    if (i % 2 === 1) {
      const w = 80 + (44 - i) * 0.25;   // bench goes up through the diet
      s.lb_workouts["w" + i] = { id: "w" + i, name: "Upper", start: Date.parse(d + "T15:00:00Z"), end: Date.parse(d + "T16:00:00Z"), exercises: [{ exId: "bench-press-barbell", unit: "kg", sets: [{ t: "w", w: 40, r: 10, done: true }, { t: "n", w, r: 5, done: true }, { t: "n", w, r: 5, done: true }] }] };
      s.cardio[d] = { date: d, sessions: [{ id: "c" + i, kind: i % 4 === 1 ? "treadmill" : "stairs", min: 30, speed: i % 4 === 1 ? 4 : null, incline: i % 4 === 1 ? 3 : null, km: i % 4 === 1 ? 2 : null, kmCalc: i % 4 === 1, hrAvg: 128, effort: 2, kcal: 210, kcalSrc: i % 4 === 1 ? "est" : "machine" }] };
    }
  }
  s.markers["waist-1"] = { id: "waist-1", name: "Waist", unit: "cm", kind: "num", entries: [{ id: "e1", date: "2026-11-01", v: 95 }, { id: "e2", date: "2026-12-01", v: 92.5 }] };
  s.markers["bp-1"] = { id: "bp-1", name: "Blood pressure", unit: "mmHg", kind: "bp", entries: [{ id: "e1", date: "2026-12-01", v: 121, v2: 78 }] };
  s.meals["m1"] = { id: "m1", name: "Chicken and rice", items: [{ name: "Chicken", kcal: 330, p: 62, c: 0, f: 7 }, { name: "Rice", kcal: 260, p: 5, c: 56, f: 1 }], uses: 6 };
  s.barcodes["my-greek-yogurt"] = { code: "my-greek-yogurt", name: "Greek yogurt", per100: { kcal: 60, p: 10, c: 4, f: 0.4 }, serving: { g: 170, label: "1 pot" }, source: "manual" };
  return s;
}

test("the coaching tools are listed with the right kind, follow the naming rule and switch off as a group", async () => {
  const l = toolList(), names = COACH_TOOLS.map(t => t.name);
  assert.equal(names.length, 14); names.forEach(n => assert.ok(l.find(t => t.name === n)));
  assert.deepEqual(COACH_TOOLS.filter(t => !t.readOnly).map(t => t.name).sort(), ["log_supplement", "remove_recipe", "save_recipe", "save_restaurant_meal", "update_supplement"]);
  assert.equal(toolList({ coach: "off" }).length, l.length - 14); assert.equal(toolList({ coach: "off", activity: "off" }).length, l.length - 18);
  await assert.rejects(run(fakeStore(account()), "get_cardio", {}, { coach: "off" }), e => e.code === "tool_disabled");
  assert.deepEqual(SUPPS, require("../../modules/supps-drinks/supps-drinks.js").SUPPS, "supplement defaults match the app");
});

test("get_nutrition_summary: weekly and monthly averages from complete days; partial, planned-only and unlogged days are named, not averaged", async () => {
  const r = await run(fakeStore(account()), "get_nutrition_summary", { days: 14 });
  assert.equal(r.averages_complete_days_only.calories, 2000); assert.equal(r.averages_complete_days_only.protein, 165);
  assert.deepEqual(r.diaries, { complete: 10, partial: 1, planned_only: 1, not_logged: 1 });
  assert.equal(r.daily.find(d => d.date === addDays(TODAY, -3)).diary, "partial"); assert.equal(r.daily.find(d => d.date === addDays(TODAY, -5)).calories, null);
  assert.equal(r.daily.find(d => d.date === TODAY).diary, "today_in_progress");
  assert.equal(r.weekly.length, 2); assert.equal(r.weekly[1].calories, 2000); assert.ok(r.monthly.length >= 1); assert.equal(r.averages_complete_days_only.days_at_or_over_protein_minimum, 10);
});

test("get_cardio: treadmill and StairMaster sessions with what was recorded; estimates are labelled", async () => {
  const r = await run(fakeStore(account()), "get_cardio", { days: 30 });
  assert.equal(r.total_sessions, 15); assert.equal(r.by_kind.length, 2);
  const tm = r.sessions.find(s => s.kind === "treadmill"), st = r.sessions.find(s => /stairmaster/.test(s.kind));
  assert.equal(tm.speed_kmh, 4); assert.equal(tm.incline_percent, 3); assert.equal(tm.distance_km, 2); assert.equal(tm.distance_is_calculated, true); assert.equal(tm.intensity, "steady"); assert.match(tm.calories_source, /estimate/);
  assert.equal(st.speed_kmh, null); assert.equal(st.distance_km, null); assert.match(st.calories_source, /machine/);
  const only = await run(fakeStore(account()), "get_cardio", { days: 30, kind: "StairMaster" }); assert.ok(only.total_sessions > 0 && only.sessions.every(s => /stairmaster/.test(s.kind)));
  await assert.rejects(run(fakeStore(account()), "get_cardio", { kind: "yoga" }), e => e.code === "invalid");
});

test("get_strength_progress: PRs, estimated 1RM, weekly volume and strength during the diet", async () => {
  const r = await run(fakeStore(account()), "get_strength_progress", {});
  const b = r.lifts.find(l => /Bench Press \(Barbell\)/.test(l.exercise)); assert.ok(b, JSON.stringify(r.lifts.map(l => l.exercise)));
  assert.equal(b.latest.weight_kg, 90.8); assert.equal(b.latest.reps, 5); assert.ok(Math.abs(b.latest.estimated_1rm_kg - 90.8 * (1 + 5 / 30)) < 0.2, "warm-up left out, Epley");
  assert.ok(b.personal_records.length >= 3); assert.ok(r.personal_records_last_4_weeks.length >= 5); assert.ok(b.change_last_4_weeks_percent > 0);
  assert.equal(r.weekly_training.length, 8); assert.ok(r.weekly_training[7].volume_kg > 0);
  assert.equal(r.strength_during_fat_loss.diet_start, "2026-10-25");
  const one = await run(fakeStore(account()), "get_strength_progress", { exercise: "bench" }); assert.ok(one.lifts[0].history.length >= 10);
  assert.equal((await run(fakeStore(account()), "get_strength_progress", { exercise: "zzz" })).found, false);
});

test("save_recipe: the calculator adds the ingredients, uses the cooked weight for portions, reminds about oil, and writes the app's recipe shape", async () => {
  const s = fakeStore(account());
  const args = { name: "Chicken machboos", servings: 4, cooked_weight_g: 1600, portions_g: [350], ingredients: [
    { name: "Chicken breast, raw", grams: 800, calories: 120, protein: 22.5, carbs: 0, fat: 2.6, per: "100g" },
    { name: "Basmati rice, dry", grams: 400, calories: 1440, protein: 32, carbs: 312, fat: 4 },
    { name: "Olive oil", grams: 30, calories: 265, protein: 0, carbs: 0, fat: 30 }] };
  const r = await run(s, "save_recipe", args);
  assert.equal(r.saved, true); assert.equal(r.whole_recipe.calories, 960 + 1440 + 265); assert.equal(r.per_serving.calories, Math.round(2665 / 4)); assert.equal(r.per_100_g_cooked.calories, Math.round(2665 / 16));
  assert.equal(r.portions[0].grams, 350); assert.equal(r.portions[0].calories, Math.round(2665 * 350 / 1600)); assert.equal(r.portions[0].protein, Math.round((180 + 32) * 350 / 1600 * 10) / 10);
  assert.equal(r.reminder, undefined);
  const doc = s.cols.recipes["chicken-machboos"]; const Recipes = require("../../modules/recipes/recipes.js");
  assert.deepEqual(Recipes.validate(doc), []); assert.equal(Math.round(Recipes.totals(doc).kcal), 2665); assert.equal(doc.batchG, 1600); assert.deepEqual(doc.ingredients[0].qty, { g: 800 });
  const again = await run(s, "save_recipe", Object.assign({}, args, { servings: 5 })); assert.equal(again.needs_confirmation, true); assert.equal(s.cols.recipes["chicken-machboos"].servings, 4);
  assert.equal((await run(s, "save_recipe", Object.assign({}, args, { servings: 5, confirm: true }))).per_serving.calories, 533);
  const noOil = await run(s, "save_recipe", { name: "Plain rice", ingredients: [args.ingredients[1]] }); assert.match(noOil.reminder, /oil/); assert.match(noOil.tip, /cooked_weight_g/); assert.equal(noOil.per_100_g_cooked, null);
  await assert.rejects(run(s, "save_recipe", { name: "Slip", ingredients: [{ name: "Rice", grams: 400, calories: 360, protein: 8, carbs: 78, fat: 1, per: "amount" }, { name: "Oil", grams: 10, calories: 9000, fat: 10 }] }), e => /macros add up/.test(e.message));
  const got = await run(s, "get_recipes", { query: "machboos", portion_g: [200] }); assert.equal(got.recipes[0].portions[0].calories, Math.round(2665 * 200 / 1600)); assert.equal(got.recipes[0].ingredients.length, 3);
  assert.equal((await run(s, "remove_recipe", { id: "plain-rice" })).needs_confirmation, true); assert.equal((await run(s, "remove_recipe", { id: "plain-rice", confirm: true })).removed, true);
  assert.equal(recipeNumbers(doc).raw_ingredient_weight_g, 1230);
});

test("restaurant meals: verified and estimated values are kept apart, with price, source and date", async () => {
  const s = fakeStore(account());
  const v = await run(s, "save_restaurant_meal", { restaurant: "Nutreeze", item: "Grilled chicken box", calories: 520, protein: 48, carbs: 50, fat: 12, nutrition_source: "delivery_app_listing", ordered_through: "Talabat", price: 2.75, source_url: "https://www.talabat.com/kuwait/nutreeze" });
  assert.equal(v.nutrition, "VERIFIED"); assert.equal(v.verified_on, TODAY); assert.equal(v.price, 2.75); assert.equal(v.currency, "KWD"); assert.equal(v.ordered_through, "Talabat");
  const e = await run(s, "save_restaurant_meal", { restaurant: "Corner Grill", item: "Shawarma plate", calories: 850, protein: 40, nutrition_source: "estimate" });
  assert.equal(e.nutrition, "ESTIMATE"); assert.equal(e.verified_on, undefined); assert.match(e.warning, /estimate/);
  const doc = s.cols.barcodes["rest-nutreeze-grilled-chicken-box"]; assert.equal(doc.source, "manual"); assert.equal(doc.est, false); assert.deepEqual(doc.per100, { kcal: 520, p: 48, c: 50, f: 12 }); assert.equal(doc.serving.g, 100);
  assert.equal(s.cols.barcodes["rest-corner-grill-shawarma-plate"].est, true);
  const all = await run(s, "get_restaurant_meals", {}); assert.equal(all.count, 2); assert.equal(all.verified, 1); assert.equal(all.estimated, 1);
  assert.equal((await run(s, "get_restaurant_meals", { verified_only: true })).meals[0].restaurant, "Nutreeze"); assert.equal((await run(s, "get_restaurant_meals", { query: "talabat", max_calories: 600 })).count, 1);
  assert.equal((await run(s, "save_restaurant_meal", { restaurant: "Nutreeze", item: "Grilled chicken box", calories: 600, nutrition_source: "estimate" })).needs_confirmation, true);
  await assert.rejects(run(s, "save_restaurant_meal", { restaurant: "A", item: "B", calories: 1, nutrition_source: "trust me" }), e => e.code === "invalid");
  await assert.rejects(run(s, "save_restaurant_meal", { restaurant: "A", item: "B", calories: 1, nutrition_source: "label", source_url: "javascript:alert(1)" }), e => e.code === "invalid");
  const old = await run(s, "get_restaurant_meals", {}, { now: NOW + 200 * 864e5 }); assert.match(old.meals.find(m => m.restaurant === "Nutreeze").warning, /check again/);
});

test("supplements: plan with doses, daily completion, ticking and changing a dose", async () => {
  const s = fakeStore(account());
  const r = await run(s, "get_supplements", { days: 7 });
  assert.deepEqual(r.plan.map(p => p.supplement), ["Creatine", "Vitamin D3", "Omega-3", "Magnesium"]); assert.equal(r.plan[0].dose, "3 g", "the user's own dose wins"); assert.equal(r.plan[1].dose, "4,000 IU (2 caps)");
  assert.equal(r.plan[0].days_taken, 7); assert.equal(r.plan[1].days_taken, 4); assert.equal(r.days_all_taken, 4);
  const y = addDays(TODAY, -1); const l = await run(s, "log_supplement", { supplement: "vitamin d", date: y });
  assert.equal(l.logged, true); assert.equal(s.cols.days[y].supps.d3, true); assert.ok(s.cols.days[y].suppLog.d3.at); assert.equal(s.cols.days[y].food.length, 2, "the day's food is untouched");
  await run(s, "log_supplement", { supplements: ["fish oil", "magnesium"], taken: false }); assert.equal(s.cols.days[TODAY].supps.omega, false); assert.equal(s.cols.days[TODAY].supps.mag, false);
  const fresh = fakeStore({ prefs: { main: {} } }); await run(fresh, "log_supplement", { all: true }); assert.deepEqual(fresh.cols.days[TODAY].supps, { creatine: true, d3: true, omega: true, mag: true });
  await assert.rejects(run(s, "log_supplement", {}), e => e.code === "invalid"); await assert.rejects(run(s, "log_supplement", { supplement: "ashwagandha" }), e => e.code === "invalid");
  const u = await run(s, "update_supplement", { supplement: "magnesium", dose: "400 mg", time: "22:00" });
  assert.equal(u.before.dose, "1 capsule"); assert.equal(u.after.dose, "400 mg"); assert.deepEqual(s.cols.prefs.main.suppPlan.mag, { dose: "400 mg", time: "22:00" }); assert.equal(s.cols.prefs.main.profile.cutKcal, 2000);
  await assert.rejects(run(s, "update_supplement", { supplement: "creatine", time: "9pm" }), e => e.code === "invalid");
});

test("get_body_measurements: 7-day weight averages, waist from the markers, body fat only where it exists", async () => {
  const s = account(); const r = await run(fakeStore(s), "get_body_measurements", { days: 90 });
  assert.equal(r.weight.weigh_ins.length, 45); assert.ok(r.weight.change_in_window_kg < -2); assert.equal(r.weight.start_weight_kg, 92);
  assert.equal(r.waist_cm.latest.value, 92.5); assert.equal(r.waist_cm.readings, 3); assert.equal(r.waist_cm.change, -3.5); assert.equal(r.waist_cm.waist_to_height, 0.51);
  assert.equal(r.body_fat_percent, null); assert.match(r.not_available[0], /No body fat/); assert.equal(r.other_measurements[0].latest, "121/78");
  s.activity[addDays(TODAY, -2)].bodyFatPct = 22.3; const f = await run(fakeStore(s), "get_body_measurements", {}); assert.equal(f.body_fat_percent.latest.value, 22.3); assert.equal(f.body_fat_percent.latest.source, "health-connect");
});

test("get_weekly_review: one week across nutrition, activity, cardio, strength, sleep and weight; advice names its numbers and changes nothing", async () => {
  const st = fakeStore(account()); const r = await run(st, "get_weekly_review", {});
  assert.deepEqual(r.week, { from: "2026-12-01", to: "2026-12-07" });
  assert.equal(r.nutrition.complete_days, 5); assert.equal(r.nutrition.partial_days, 1); assert.equal(r.nutrition.days_not_logged, 1); assert.equal(r.nutrition.average_calories, 2000);
  assert.equal(r.activity.average_steps, 9000); assert.equal(r.cardio.sessions, 4); assert.equal(r.cardio.minutes, 120); assert.ok(r.strength.volume_kg > 0); assert.ok(r.strength.personal_records.length >= 3);
  assert.equal(r.sleep.average_hours, 7.2); assert.ok(r.weight.change_kg < 0); assert.ok(Math.abs(r.weight.trend_30_days_kg_per_week + 0.5) < 0.06); assert.equal(r.supplements.days_all_taken, 3);
  assert.ok(r.energy_balance_30_days.maintenance_kcal > 2300);
  assert.ok(r.recommendations.find(x => x.area === "supplements")); assert.ok(r.recommendations.every(x => x.because && x.advice)); assert.ok(!r.recommendations.find(x => x.area === "protein"));
  assert.equal(st.writes, 0);
  const past = await run(st, "get_weekly_review", { week_ending: "2026-11-30" }); assert.deepEqual(past.week, { from: "2026-11-24", to: "2026-11-30" }); assert.equal(past.nutrition.complete_days, 6);
  const empty = await run(fakeStore({}), "get_weekly_review", {}); assert.equal(empty.nutrition.complete_days, 0); assert.equal(empty.recommendations[0].area, "logging");
});

test("get_meal_suggestions: exact portions from the user's own foods that fit what is left; nothing is logged", async () => {
  const s = account(); s.days[TODAY] = { date: TODAY, food: [{ id: "a", name: "Breakfast", slot: "Breakfast", kcal: 1250, p: 80, c: 120, f: 40, eaten: true }], supps: {} };
  const st = fakeStore(s); const r = await run(st, "get_meal_suggestions", { workout_timing: "after_workout" });
  assert.equal(r.remaining.calories, 750); assert.ok(r.suggestions.length >= 2);
  r.suggestions.forEach(x => { assert.ok(x.total.calories <= 750 * 1.03 + 15, "never over what is left"); assert.ok(x.items.every(i => /^(0\.5|0\.75|1|1\.25|1\.5|2) x /.test(i.portion))); assert.equal(x.left_for_the_day_after.calories, 750 - x.total.calories); });
  assert.ok(r.suggestions[0].total.protein >= 55, "the best fit covers most of the protein still needed: " + JSON.stringify(r.suggestions[0]));
  assert.ok(r.suggestions.some(x => x.items.some(i => i.food === "Chicken and rice" && i.from === "saved meal")));
  assert.ok(r.suggestions.some(x => x.items.some(i => /Greek yogurt/.test(i.food) && /g\)/.test(i.portion))), "a weighed food gets grams");
  const no = await run(st, "get_meal_suggestions", { avoid: ["chicken"] }); assert.ok(no.suggestions.every(x => x.items.every(i => !/chicken/i.test(i.food))));
  const two = await run(st, "get_meal_suggestions", { meals_left: 2 }); assert.equal(two.planning_for.budget_per_meal.calories, 375); two.suggestions.forEach(x => assert.ok(x.total.calories <= 375 * 1.03 + 15));
  s.days[TODAY].food[0].kcal = 1980; assert.equal((await run(fakeStore(s), "get_meal_suggestions", {})).suggestions.length, 0);
  assert.equal(st.writes, 0);
});

test("get_energy_balance: the calories for a pace the user asks about never go under the minimum", async () => {
  const r = await run(fakeStore(account()), "get_energy_balance", { days: 30, target_loss_kg_per_week: 0.4 });
  assert.equal(r.for_the_rate_you_asked.calories, Math.round((r.tdee.best_estimate_kcal - 0.4 * 1100) / 50) * 50);
  const fast = await run(fakeStore(account()), "get_energy_balance", { days: 30, target_loss_kg_per_week: 1.2 });
  assert.equal(fast.for_the_rate_you_asked.calories, 1800); assert.match(fast.for_the_rate_you_asked.note, /minimum of 1800/); assert.match(fast.for_the_rate_you_asked.note, /1% of body weight/);
  await assert.rejects(run(fakeStore(account()), "get_energy_balance", { target_loss_kg_per_week: 5 }), e => e.code === "invalid");
});

test("get_meal_suggestions leaves out a fixed food the account took off its list (Adonis)", async () => {
  const day = d => ({ date: d, food: [{ id: "a" + d, name: "Adonis Protein Cookie Dough (50 g)", slot: "Fixed", kcal: 192, p: 22, c: 11.4, f: 6.2, eaten: true }, { id: "b" + d, name: "Greek yogurt 200 g", slot: "Snack", kcal: 190, p: 20, c: 8, f: 8, eaten: true }] });
  const days = { "2026-12-05": day("2026-12-05"), "2026-12-06": day("2026-12-06"), "2026-12-07": { date: "2026-12-07", food: [] } };
  const has = async prefs => JSON.stringify(await run(fakeStore({ days, prefs: { main: prefs } }), "get_meal_suggestions", { meals_left: 2 })).includes("Adonis");
  assert.equal(await has({}), true);
  assert.equal(await has({ autoFoodsRetired: { adonis: "2026-12-09" }, autoFoods: {} }), false);
  assert.equal(await has({ autoFoodsRetired: { adonis: "2026-12-09" }, autoFoods: { adonis: { id: "adonis", name: "Adonis" } } }), true, "added back by hand");
});
