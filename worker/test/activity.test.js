// Activity and energy tools (worker/src/activity.js): the maths and the four read-only plugin tools.
import test from "node:test";
import assert from "node:assert/strict";
import { toolList, runTool, ACTIVITY_TOOLS } from "../src/account.js";
import { mifflin, activityFactor, weightSlope, rolling7, diaryOf, energyBalance, KCAL_PER_KG } from "../src/activity.js";

function fakeStore(seed) {
  const cols = JSON.parse(JSON.stringify(seed || {}));
  const doc = (c, id) => cols[c] && cols[c][id] !== undefined ? { data: JSON.parse(JSON.stringify(cols[c][id])), updateTime: "t0", id } : null;
  const refuse = () => { throw new Error("read-only tools must not write"); };
  return { cols, async get(c, id) { return doc(c, id); }, async list(c) { return Object.keys(cols[c] || {}).sort().map(id => doc(c, id)); },
    async query(c, { field, from, to, limit, desc }) {
      let d = Object.keys(cols[c] || {}).map(id => doc(c, id));
      const v = x => !field || field === "__name__" ? x.id : x.data[field];
      d = d.filter(x => (from == null || v(x) >= from) && (to == null || v(x) <= to)).sort((a, b) => v(a) < v(b) ? -1 : 1);
      if (desc !== false) d.reverse();
      return d.slice(0, limit || 50);
    }, set: refuse, merge: refuse, remove: refuse };
}
const TODAY = "2026-12-08", NOW = Date.parse("2026-12-08T09:00:00Z");
const ctx = { now: NOW, tz: "Asia/Kuwait" };
const run = (s, name, args, extra) => runTool(s, name, args, Object.assign({}, ctx, extra));
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const food = (kcal, p = 160) => [{ id: "a", name: "Meal", slot: "Meal 1", kcal: kcal * 0.6, p: p * 0.6, c: 100, f: 30, eaten: true }, { id: "b", name: "Meal", slot: "Meal 2", kcal: kcal * 0.4, p: p * 0.4, c: 60, f: 20, eaten: true }];

// 35 days: eats 2,000, loses 0.5 kg a week => maintenance 2,550.
function account({ days = 35, skip = [], activity = true, prefsActivity = true } = {}) {
  const s = { days: {}, weights: {}, activity: {}, lb_workouts: {}, cardio: {}, prefs: { main: { profile: { cutKcal: 2000 }, goalSetup: { at: "2026-09-01T00:00:00Z", answers: { sex: "male", age: 30, heightCm: 180, kg: 92 } } } } };
  if (prefsActivity) s.prefs.activity = { enabled: true, lastSyncAt: NOW - 3600e3, granted: { steps: true, distance: true, restingHeartRate: false } };
  for (let i = days; i >= 0; i--) {
    const d = addDays(TODAY, -i);
    s.weights[d] = { date: d, kg: Math.round((90 - (days - i) * 0.5 / 7 + (i % 2 ? 0.2 : -0.2)) * 100) / 100 };
    if (!skip.includes(i)) s.days[d] = { date: d, food: food(2000), steps: { count: 8000 + (i % 3) * 500, source: "health-connect" }, sleep: 7 };
    else s.days[d] = { date: d, food: [], steps: { count: 6000 } };
    if (activity) s.activity[d] = { date: d, steps: 9000 + (i % 3) * 500, distanceM: 6500, activeKcal: 520, totalKcal: 2700, exerciseMin: i % 2 ? 45 : 0, sessions: i % 2 ? [{ type: "strength", min: 45, o: "com.sec.android.app.shealth" }] : [], hrAvg: 72, hrMin: 48, hrMax: 150, src: { steps: ["com.sec.android.app.shealth"] }, at: NOW };
    if (i % 2) s.lb_workouts["w" + i] = { id: "w" + i, name: "Upper A", start: Date.parse(d + "T15:00:00Z"), end: Date.parse(d + "T16:00:00Z"), exercises: [] };
  }
  return s;
}

test("Mifflin-St Jeor, the step factor, the fitted slope and the rolling average", () => {
  assert.equal(mifflin({ sex: "male", age: 30, heightCm: 180, kg: 90 }), 1880);
  assert.equal(mifflin({ sex: "female", age: 30, heightCm: 165, kg: 60 }), 1320);
  assert.equal(mifflin({ sex: "male", age: 30, kg: 90 }), null);
  assert.equal(activityFactor(4000, 0), 1.3); assert.equal(activityFactor(9000, 4), 1.55); assert.equal(activityFactor(null, 4), null);
  const ws = Array.from({ length: 15 }, (_, i) => ({ date: addDays("2026-11-01", i), kg: 90 - i * 0.1 }));
  const f = weightSlope(ws); assert.ok(Math.abs(f.slopeKgPerDay + 0.1) < 1e-9); assert.equal(f.n, 15); assert.equal(f.spanDays, 14);
  assert.equal(weightSlope(ws.slice(0, 2)), null);
  assert.equal(rolling7(ws)[14].avg7, 88.9);
});

test("a food day is complete, partial, planned only or not logged; planned rows never count as eaten", () => {
  assert.equal(diaryOf({ food: food(2000) }, 2000).status, "complete");
  assert.equal(diaryOf({ food: [{ kcal: 300, eaten: true }] }, 2000).status, "partial");
  const planned = diaryOf({ food: [{ kcal: 900, eaten: false }, { kcal: 900, eaten: false }] }, 2000);
  assert.equal(planned.status, "planned_only"); assert.equal(planned.eaten.kcal, 0); assert.equal(planned.plannedKcal, 1800);
  assert.equal(diaryOf(undefined, 2000).status, "not_logged");
});

test("the four tools are listed, read-only, and can be switched off as a group", async () => {
  const names = ["get_activity", "get_activity_summary", "get_health_metrics", "get_energy_balance"];
  assert.deepEqual(ACTIVITY_TOOLS.map(t => t.name), names);
  const l = toolList(); names.forEach(n => { const t = l.find(x => x.name === n); assert.ok(t && t.readOnly && !t.destructive); });
  assert.equal(toolList({ activity: "off" }).filter(t => names.includes(t.name)).length, 0);
  assert.equal(toolList({ activity: "off" }).length, l.length - 4);
  await assert.rejects(run(fakeStore(account()), "get_activity", {}, { activity: "off" }), e => e.code === "tool_disabled");
  assert.ok((await run(fakeStore(account()), "get_day", {}, { activity: "off" })).date, "the other tools keep working");
});

test("get_activity: daily rows from the synced data, nulls where nothing was recorded, Mizan workouts beside them", async () => {
  const s = account(); delete s.activity["2026-12-05"]; delete s.days["2026-12-05"];
  const r = await run(fakeStore(s), "get_activity", { days: 7 });
  assert.equal(r.days.length, 7); assert.equal(r.from, "2026-12-02"); assert.equal(r.to, TODAY);
  const d = r.days.find(x => x.date === "2026-12-07");
  assert.equal(d.steps, 9500); assert.equal(d.distance_km, 6.5); assert.equal(d.active_calories, 520); assert.equal(d.total_calories_burned, 2700); assert.equal(d.exercise_minutes, 45);
  assert.equal(d.training_day, true); assert.equal(d.mizan_workouts[0].minutes, 60); assert.deepEqual(d.sources.steps, ["com.sec.android.app.shealth"]);
  const gap = r.days.find(x => x.date === "2026-12-05"); assert.equal(gap.steps, null); assert.equal(gap.total_calories_burned, null);
  assert.deepEqual(r.days_without_any_data, ["2026-12-05"]);
  assert.equal(r.activity_sharing.enabled, true); assert.deepEqual(r.activity_sharing.not_allowed_on_phone, ["restingHeartRate"]);
  await assert.rejects(run(fakeStore(s), "get_activity", { days: 10 }), e => e.code === "invalid");
  await assert.rejects(run(fakeStore(s), "get_activity", { from: "2026-01-01", to: "2026-12-01" }), e => e.code === "invalid");
});

test("an account that never switched activity sharing on still gets the steps Mizan already had, and is told how to enable the rest", async () => {
  const r = await run(fakeStore(account({ activity: false, prefsActivity: false })), "get_activity_summary", { days: 30 });
  assert.equal(r.activity_sharing.enabled, false); assert.match(r.activity_sharing.message, /Activity for ChatGPT/);
  assert.equal(r.averages.steps.days_with_data, 29); assert.ok(r.averages.steps.average > 8000);
  assert.equal(r.averages.total_calories_burned.average, null);
  const empty = await run(fakeStore({}), "get_energy_balance", {});
  assert.equal(empty.tdee.best_estimate_kcal, null); assert.equal(empty.confidence.level, "low"); assert.ok(empty.missing_or_incomplete.length >= 3);
});

test("get_activity_summary: 30-day averages leave out today, split training and rest days, compare with the period before", async () => {
  const r = await run(fakeStore(account({ days: 70 })), "get_activity_summary", { days: 30 });
  assert.equal(r.averages.steps.days_with_data, 29); assert.ok(r.averages.steps.average >= 9000 && r.averages.steps.average <= 10000);
  assert.equal(r.training_days.days + r.rest_days.days, 29); assert.ok(r.training_days.days >= 14);
  assert.equal(r.training_days.average_exercise_minutes, 45); assert.equal(r.rest_days.average_exercise_minutes, 0);
  assert.equal(typeof r.trend.steps.change_vs_previous_period_percent, "number"); assert.ok(r.weeks.length >= 4);
  assert.ok((await run(fakeStore(account({ days: 100 })), "get_activity_summary", { days: 90 })).averages.steps.days_with_data === 89);
});

test("get_health_metrics: typed weigh-ins win over a Health Connect weight; missing metrics are null", async () => {
  const s = account(); s.activity["2026-12-07"].hcKg = 95; s.activity["2026-12-07"].bodyFatPct = 21.4; s.activity["2026-12-07"].restHr = 55;
  delete s.weights["2026-12-06"]; s.activity["2026-12-06"].hcKg = 88.44; delete s.days["2026-12-06"].sleep; s.activity["2026-12-06"].sleepH = 6.5;
  const r = await run(fakeStore(s), "get_health_metrics", { days: 7 });
  const a = r.days.find(x => x.date === "2026-12-07"), b = r.days.find(x => x.date === "2026-12-06");
  assert.equal(a.weight_source, "typed in Mizan"); assert.notEqual(a.weight_kg, 95); assert.equal(a.body_fat_percent, 21.4); assert.equal(a.resting_heart_rate, 55); assert.equal(a.heart_rate.average, 72);
  assert.equal(b.weight_kg, 88.4); assert.match(b.weight_source, /not saved/); assert.equal(b.sleep_hours, 6.5); assert.equal(b.sleep_source, "health-connect"); assert.equal(b.resting_heart_rate, null);
  assert.equal(r.summary.latest_body_fat_percent.value, 21.4); assert.equal(r.summary.average_resting_heart_rate, 55);
});

test("get_energy_balance: maintenance from intake and the weight trend, a floor-respecting range, advice only", async () => {
  const st = fakeStore(account());
  const r = await run(st, "get_energy_balance", { days: 30 });
  assert.equal(r.window.to, "2026-12-07"); assert.equal(r.window.from, "2026-11-08");
  assert.equal(r.intake.average_kcal, 2000); assert.equal(r.intake.complete_days, 30);
  assert.ok(Math.abs(r.weight.trend_kg_per_week + 0.5) < 0.06, "trend " + r.weight.trend_kg_per_week);
  assert.equal(r.tdee.basis, "intake_and_weight_trend"); assert.ok(Math.abs(r.tdee.best_estimate_kcal - 2550) <= 100, "tdee " + r.tdee.best_estimate_kcal);
  assert.ok(r.bmr_kcal > 1800 && r.bmr_kcal < 1900);
  assert.equal(r.tdee.device_estimate_kcal, 2700, "the watch figure is reported, not used");
  assert.equal(r.balance.meaning, "deficit"); assert.ok(r.balance.kcal_per_day < -400);
  assert.ok(r.recommended_fat_loss.calories.low >= 1800 && r.recommended_fat_loss.calories.high <= r.tdee.best_estimate_kcal);
  assert.ok(r.recommended_fat_loss.protein_g.low >= 1.6 * 88);
  assert.equal(r.target_review.verdict, "keep"); assert.equal(r.target_review.changed_anything, false); assert.equal(r.target_review.current_target, 2000);
  assert.ok(["high", "medium"].includes(r.confidence.level)); assert.ok(r.methodology.length >= 4);
  assert.equal(JSON.stringify(st.cols.prefs.main.profile), JSON.stringify({ cutKcal: 2000 }), "targets untouched");
});

test("missing food logs are left out, never counted as zero; too few of them lowers confidence instead of the estimate", () => {
  const base = { today: TODAY, days: 28, targets: { kcal: 2000 }, floor: 1800, person: { sex: "male", age: 30, heightCm: 180 }, steps: {}, activity: {}, workoutDates: [] };
  const weights = [], foodDays = {}, some = {};
  for (let i = 35; i >= 1; i--) { const d = addDays(TODAY, -i); weights.push({ date: d, kg: 90 - (35 - i) * 0.5 / 7 }); foodDays[d] = { food: food(2000) }; base.steps[d] = 9000; if (i % 4 !== 0) some[d] = { food: food(2000) }; }
  const full = energyBalance(Object.assign({}, base, { weights, food: foodDays }));
  const gaps = energyBalance(Object.assign({}, base, { weights, food: some }));
  assert.equal(full.intake.average_kcal, 2000); assert.equal(gaps.intake.average_kcal, 2000, "7 unlogged days do not pull the average down");
  assert.equal(gaps.intake.days_not_logged_left_out, 7); assert.equal(gaps.tdee.best_estimate_kcal, full.tdee.best_estimate_kcal);
  assert.equal(full.tdee.best_estimate_kcal, 2550); assert.equal(Math.round(0.5 * KCAL_PER_KG / 7), 550);
  assert.equal(full.confidence.level, "high"); assert.equal(gaps.confidence.level, "medium");
  const few = {}; Object.keys(foodDays).slice(-6).forEach(d => few[d] = foodDays[d]);
  const thin = energyBalance(Object.assign({}, base, { weights, food: few }));
  assert.equal(thin.tdee.basis, "bmr_and_activity"); assert.equal(thin.confidence.level, "low"); assert.ok(thin.missing_or_incomplete.some(m => /complete food log/.test(m)));
  assert.equal(thin.target_review.verdict, "keep");
});

test("the recommendation never goes under the configured minimum, and a flat trend at the minimum says move more, not eat less", () => {
  const weights = [], foodDays = {}, steps = {};
  for (let i = 35; i >= 1; i--) { const d = addDays(TODAY, -i); weights.push({ date: d, kg: 70 + (i % 2 ? 0.1 : -0.1) }); foodDays[d] = { food: food(2000, 130) }; steps[d] = 5000; }
  const r = energyBalance({ today: TODAY, days: 28, weights, food: foodDays, steps, activity: {}, workoutDates: [], targets: { kcal: 2000 }, floor: 2000, person: { sex: "male", age: 30, heightCm: 175 } });
  assert.ok(Math.abs(r.tdee.best_estimate_kcal - 2000) <= 50);
  assert.equal(r.recommended_fat_loss.calories.low, 2000); assert.equal(r.recommended_fat_loss.calories.high, 2000); assert.match(r.recommended_fat_loss.note, /minimum of 2000/);
  assert.equal(r.target_review.verdict, "keep_at_minimum");
  const fast = energyBalance({ today: TODAY, days: 28, weights: weights.map((w, i) => ({ date: w.date, kg: 90 - i * 0.2 })), food: foodDays, steps, activity: {}, workoutDates: [], targets: { kcal: 2000 }, floor: 1800, person: { sex: "male", age: 30, heightCm: 175 } });
  assert.equal(fast.target_review.verdict, "consider_raising");
  const week = energyBalance({ today: TODAY, days: 7, weights, food: foodDays, steps, activity: {}, workoutDates: [], targets: { kcal: 2000 }, floor: 1800, person: { sex: "male", age: 30, heightCm: 175 } });
  assert.equal(week.weight.trend_kg_per_week, null); assert.equal(week.tdee.basis, "bmr_and_activity"); assert.ok(week.missing_or_incomplete.some(m => /too short/.test(m)));
});

test("a day with only Health Connect's resting-energy total is not measured activity", async () => {
  const { measured } = await import("../src/activity.js");
  assert.equal(measured({ totalKcal: 1900 }), false);
  assert.equal(measured({ totalKcal: 1900, exerciseMin: 0, sessions: [] }), false);
  assert.equal(measured({ totalKcal: 2600, steps: 4000 }), true);
  assert.equal(measured({ totalKcal: 2600, activeKcal: 300 }), true);
});

test("sleep is worded in hours and minutes", async () => {
  const { hm } = await import("../src/activity.js");
  assert.equal(hm(6.33), "6 h 20 m"); assert.equal(hm(7), "7 h 0 m"); assert.equal(hm(null), null);
});

test("7 Dec 2026: the day comes from Samsung Health alone; Fitbit's and the phone's numbers are shown aside, resting is total minus active", async () => {
  const SH = "com.sec.android.app.shealth", FB = "com.fitbit.FitbitMobile";
  const s = account();
  s.prefs.activity = Object.assign({}, s.prefs.activity, { mainSource: SH });
  s.activity["2026-12-07"] = { date: "2026-12-07", main: SH, steps: 2793, distanceM: 2240, activeKcal: 153, totalKcal: 2083, exerciseMin: null,
    by: { steps: { [SH]: 2793 }, distanceM: { [SH]: 2240, android: 1790 }, activeKcal: { [SH]: 153, android: 230 }, totalKcal: { [SH]: 2083, [FB]: 1850 }, exerciseMin: { [FB]: 12 } }, at: NOW };
  const r = await run(fakeStore(s), "get_activity", { days: 7 });
  const d = r.days.find(x => x.date === "2026-12-07");
  assert.deepEqual([d.steps, d.distance_km, d.active_calories, d.total_calories_burned, d.resting_calories, d.exercise_minutes], [2793, 2.24, 153, 2083, 1930, null]);
  assert.equal(d.source, "Samsung Health"); assert.deepEqual(d.not_shared_by_source, ["exercise_minutes"]);
  assert.deepEqual(d.other_apps_recorded, { distance_km: { "the phone itself (Android)": 1.79 }, active_calories: { "the phone itself (Android)": 230 }, total_calories_burned: { Fitbit: 1850 }, exercise_minutes: { Fitbit: 12 } });
  assert.equal(r.activity_sharing.main_source, "Samsung Health (automatic)");
});

test("10 Dec 2026: a total that Health Connect returns identically for several apps is not Samsung Health's own number", async () => {
  const SH = "com.sec.android.app.shealth", GF = "com.google.android.apps.fitness", FB = "com.fitbit.FitbitMobile";
  const { ownTotal } = await import("../src/activity.js");
  const day = { date: "2026-12-07", main: SH, steps: 2793, distanceM: null, activeKcal: null, totalKcal: 1983,
    by: { steps: { [SH]: 2793, android: 2792 }, distanceM: { android: 1790 }, activeKcal: { android: 230 }, totalKcal: { [SH]: 1983, android: 1983, [GF]: 1983, [FB]: 1850 } }, at: NOW };
  assert.equal(ownTotal(day), null);
  assert.equal(ownTotal(Object.assign({}, day, { activeKcal: 153, by: Object.assign({}, day.by, { activeKcal: { [SH]: 153 } }) })), 1983, "an app that shares active calories keeps its total");
  assert.equal(ownTotal({ totalKcal: 2700 }), 2700, "older documents without per-app values are unchanged");
  const s = account(); s.activity["2026-12-07"] = day;
  const r = await run(fakeStore(s), "get_activity", { days: 7 });
  const d = r.days.find(x => x.date === "2026-12-07");
  assert.equal(d.total_calories_burned, null); assert.equal(d.resting_calories, null); assert.equal(d.health_connect_calculated_total, 1983);
  assert.deepEqual(d.not_shared_by_source, ["distance_km", "active_calories", "total_calories_burned"]);
  assert.equal(d.steps, 2793);
});
