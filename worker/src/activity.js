/* Activity and energy tools for the ChatGPT plugin (read-only; nothing here writes to the account).
 *
 * Data read:
 *   activity/{date}   what the phone synced from Health Connect (modules/health-activity):
 *                     {date, steps, distanceM, activeKcal, totalKcal, exerciseMin, sessions:[{s,e,min,type,o}],
 *                      hrAvg, hrMin, hrMax, restHr, bodyFatPct, hcKg, sleepH, src:{metric:[app ids]}, at, via}
 *                     A metric with no reading is ABSENT, never 0.
 *   prefs/activity    {enabled, consentAt, lastSyncAt, lastError, granted:{...}, from}
 *   days/{date}       food rows (eaten / planned), steps the Steps card already synced, sleep
 *   weights/{date}    weigh-ins (typed ones are the main source), lb_workouts, cardio/{date}, prefs/main
 *
 * Rules (Aziz, Dec 8 2026): a day without a food log is left out, never counted as 0 kcal; planned rows are not
 * eaten rows; exercise calories are never added on top of a total; watch calories are an estimate and only a
 * cross-check; weight change comes from a fitted trend, never from two single weigh-ins; the answer is a
 * recommendation and no target is ever changed here.
 */
import { err, localDate } from "./core.js";

export const KCAL_PER_KG = 7700;          // energy in 1 kg of body-weight change, the usual approximation
const WINDOWS = [7, 14, 30, 90];
const r1 = v => Math.round(+v * 10) / 10;
const r2 = v => Math.round(+v * 100) / 100;
const r50 = v => Math.round(+v / 50) * 50;
/** Hours as "6 h 20 m": Aziz reads sleep in hours and minutes, not decimals. */
export const hm = h => { if (h == null || !Number.isFinite(+h)) return null; const m = Math.round(+h * 60); return Math.floor(m / 60) + " h " + (m % 60) + " m"; };
const num = v => typeof v === "number" && Number.isFinite(v) ? v : (typeof v === "string" && v !== "" && Number.isFinite(+v) ? +v : null);
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
const datesIn = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };

// ---- pure maths (tested in worker/test/activity.test.js) ---------------------------------------------------------

/** Mifflin-St Jeor 1990. null when sex, age, height or weight is missing. */
export function mifflin({ sex, age, heightCm, kg }) {
  if (!(sex === "male" || sex === "female") || !(age > 0) || !(heightCm > 0) || !(kg > 0)) return null;
  return Math.round(10 * kg + 6.25 * heightCm - 5 * age + (sex === "male" ? 5 : -161));
}

/** Activity factor from average daily steps (step bands after Tudor-Locke) plus a small allowance for lifting. */
export function activityFactor(avgSteps, workoutsPerWeek) {
  let f = avgSteps == null ? null : avgSteps < 5000 ? 1.3 : avgSteps < 7500 ? 1.4 : avgSteps < 10000 ? 1.5 : avgSteps < 12500 ? 1.6 : 1.7;
  if (f == null) return null;
  if (workoutsPerWeek >= 3) f += 0.05;
  return r2(f);
}

/** Least-squares line through weigh-ins. -> {slopeKgPerDay, se, n, spanDays, residualSd} or null with under 3 points. */
export function weightSlope(ws) {
  const pts = ws.filter(w => w && num(w.kg) != null).map(w => ({ x: daysBetween(ws[0].date, w.date), y: +w.kg }));
  const n = pts.length; if (n < 3) return null;
  const mx = mean(pts.map(p => p.x)), my = mean(pts.map(p => p.y));
  const sxx = pts.reduce((s, p) => s + (p.x - mx) ** 2, 0); if (!sxx) return null;
  const slope = pts.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx;
  const rss = pts.reduce((s, p) => s + (p.y - (my + slope * (p.x - mx))) ** 2, 0);
  const sd = Math.sqrt(rss / Math.max(1, n - 2));
  return { slopeKgPerDay: slope, se: sd / Math.sqrt(sxx), n, spanDays: pts[n - 1].x - pts[0].x, residualSd: sd };
}

/** Rolling average: each weigh-in's mean with the weigh-ins of the 6 days before it. */
export function rolling7(ws) {
  return ws.map(w => { const from = addDays(w.date, -6); const set = ws.filter(o => o.date >= from && o.date <= w.date); return { date: w.date, kg: w.kg, avg7: r2(mean(set.map(o => +o.kg))) }; });
}

/** One day's food diary. complete = enough eaten rows that the total can stand for the day. */
export function diaryOf(day, targetKcal) {
  const rows = Array.isArray(day && day.food) ? day.food : [];
  const eatenRows = rows.filter(i => i && i.eaten), plannedRows = rows.filter(i => i && !i.eaten);
  const s = (list, k) => list.reduce((a, i) => a + (+i[k] || 0), 0);
  const eaten = { kcal: Math.round(s(eatenRows, "kcal")), p: r1(s(eatenRows, "p")), c: r1(s(eatenRows, "c")), f: r1(s(eatenRows, "f")) };
  const need = Math.max(900, 0.5 * (targetKcal || 2000));
  const status = !eatenRows.length ? (plannedRows.length ? "planned_only" : "not_logged") : (eaten.kcal >= need && eatenRows.length >= 2 ? "complete" : "partial");
  return { status, eaten, eatenRows: eatenRows.length, plannedKcal: Math.round(s(plannedRows, "kcal")), plannedRows: plannedRows.length, estimatedRows: eatenRows.filter(i => i.est || i.estimated).length };
}

/**
 * The whole energy picture for a window that ends yesterday (today is still being logged).
 * input: {today, days, weights:[{date,kg,source}] ascending, food:{date: day doc}, activity:{date: activity doc},
 *         steps:{date: n}, workoutDates:[date], person:{sex,age,heightCm}, targets:{kcal,proteinMin,proteinMax,fatLo,fatHi,carbsLo,carbsHi},
 *         floor, planStart}
 */
/** True when the day has activity the phone or watch measured, not only Health Connect's resting-energy fill-in. */
export function measured(a) { return !!a && (num(a.steps) != null || num(a.activeKcal) != null || num(a.exerciseMin) > 0 || (Array.isArray(a.sessions) && a.sessions.length > 0)); }

/**
 * The day's total calories as the main app itself recorded them, or null. Health Connect answers a "total calories"
 * question for any app, even one that never wrote calories, with its own calculation (seen Dec 10 2026: Samsung
 * Health, Google Fit and the phone all "had" the same 1,983 while Samsung Health's own screen said 2,083). So when
 * the main app shared no active calories and its total equals another app's, it is not that app's number.
 */
export function ownTotal(a) {
  const t = a ? num(a.totalKcal) : null; if (t == null) return null;
  const by = a.by && typeof a.by === "object" ? a.by : null;
  if (!by || !a.main || !by.totalKcal) return t;
  const hasActive = by.activeKcal && num(by.activeKcal[a.main]) != null;
  const twin = Object.keys(by.totalKcal).some(app => app !== a.main && num(by.totalKcal[app]) === num(by.totalKcal[a.main]));
  return !hasActive && twin ? null : t;
}

export function energyBalance(input) {
  const N = input.days, to = addDays(input.today, -1), from = addDays(input.today, -N);
  const dates = datesIn(from, to), missing = [], method = [], notes = [];
  const targets = input.targets || {}, floor = input.floor;

  // -- weight: rolling averages and a fitted trend, never single weigh-ins
  const all = (input.weights || []).filter(w => num(w.kg) != null).sort((a, b) => a.date < b.date ? -1 : 1);
  const ws = all.filter(w => w.date >= from && w.date <= to);
  const roll = rolling7(all.filter(w => w.date <= to));
  const latestAvg = roll.length ? roll[roll.length - 1].avg7 : null;
  const kgNow = latestAvg != null ? latestAvg : null;
  const fit = weightSlope(ws);
  const needW = N >= 28 ? 8 : N >= 14 ? 6 : 99;
  const trendOk = !!fit && fit.n >= needW && fit.spanDays >= Math.min(N - 4, 10);
  const perWeek = fit ? fit.slopeKgPerDay * 7 : null;
  if (!all.length) missing.push("No weigh-ins in Mizan. Log your morning weight on most days.");
  else if (!trendOk) missing.push(N < 14 ? "A 7-day window is too short to read a weight trend (water moves the scale more than fat does in a week). Ask for 14 days or more." : "Only " + ws.length + " weigh-ins in the last " + N + " days; " + needW + " or more, spread over the window, are needed for a trend.");

  // -- intake: eaten rows on complete days only; unlogged and partial days are left out, not counted as 0
  const diary = dates.map(d => Object.assign({ date: d }, diaryOf(input.food && input.food[d], targets.kcal)));
  const complete = diary.filter(d => d.status === "complete");
  const count = st => diary.filter(d => d.status === st).length;
  const avgIntake = complete.length ? Math.round(mean(complete.map(d => d.eaten.kcal))) : null;
  const avgMacro = k => complete.length ? r1(mean(complete.map(d => d.eaten[k]))) : null;
  const needF = Math.max(N >= 14 ? 10 : 5, Math.ceil(N * 0.6));
  const intakeOk = complete.length >= Math.min(needF, N);
  if (!complete.length) missing.push("No complete food days in the window.");
  else if (!intakeOk) missing.push("Only " + complete.length + " of " + N + " days have a complete food log (" + needF + " needed). Averages from so few days can mislead.");
  if (count("partial")) notes.push(count("partial") + " day(s) with a partial food log were left out of the averages.");
  if (count("not_logged") + count("planned_only")) notes.push((count("not_logged") + count("planned_only")) + " day(s) with no eaten food logged were left out; they are not treated as zero calories.");
  const est = complete.reduce((s, d) => s + d.estimatedRows, 0); if (est) notes.push(est + " eaten item(s) carry estimated numbers.");

  // -- resting energy (Mifflin-St Jeor) on the 7-day average weight
  const person = input.person || {};
  const bmr = kgNow != null ? mifflin({ sex: person.sex, age: person.age, heightCm: person.heightCm, kg: kgNow }) : null;
  if (bmr == null) missing.push(kgNow == null ? "BMR needs a body weight." : "BMR needs sex, age and height: answer the goal questions in Mizan (Settings > Your numbers).");
  else method.push("BMR: Mifflin-St Jeor (10 x kg + 6.25 x cm - 5 x age " + (person.sex === "male" ? "+ 5" : "- 161") + ") on your 7-day average weight of " + kgNow + " kg. Typical error is about 10% either way.");

  // -- activity
  const stepVals = dates.map(d => num(input.steps && input.steps[d])).filter(v => v != null && v > 0);
  const avgSteps = stepVals.length >= Math.min(4, N) ? Math.round(mean(stepVals)) : null;
  if (avgSteps == null) missing.push("Steps are missing for most days of the window.");
  const wDates = new Set((input.workoutDates || []).filter(d => d >= from && d <= to));
  const perWk = r1(wDates.size * 7 / N);
  const factor = activityFactor(avgSteps, perWk);
  const formula = bmr != null && factor != null ? r50(bmr * factor) : null;
  if (formula != null) method.push("Activity estimate: BMR x " + factor + " for an average of " + avgSteps.toLocaleString("en-US") + " steps a day and " + perWk + " workouts a week. Step-based factors are rough (about 15% either way).");
  // The watch's total already contains resting energy and exercise, so nothing is added to it.
  // Health Connect fills 'total calories burned' with resting energy alone on days with no activity records, so only days with measured activity count.
  const devVals = dates.map(d => { const a = input.activity && input.activity[d]; return a && measured(a) ? ownTotal(a) : null; }).filter(v => v != null && (bmr == null ? v > 800 : v >= bmr * 0.8));
  const device = devVals.length >= Math.min(5, N) ? r50(mean(devVals)) : null;
  if (device != null) method.push("Watch / phone total: average of " + devVals.length + " day(s) of Health Connect 'total calories burned'. Wearables are often 20% or more off, so this is only a cross-check, and exercise calories are not added on top of it.");

  // -- maintenance from what was eaten and how the trend moved
  let fromData = null;
  if (trendOk && intakeOk && N >= 14) {
    const mid = avgIntake - fit.slopeKgPerDay * KCAL_PER_KG;
    const swing = Math.min(600, Math.abs(fit.se * KCAL_PER_KG));
    fromData = { tdee: r50(mid), low: r50(mid - swing), high: r50(mid + swing) };
    method.push("Maintenance from your own data: average intake on complete days (" + avgIntake + " kcal) minus the fitted weight trend (" + r2(perWeek) + " kg a week x " + KCAL_PER_KG + " kcal per kg / 7). The range is one standard error of the trend.");
  }
  if (fit && fit.residualSd > 0.7) notes.push("Your weigh-ins swing about " + r1(fit.residualSd) + " kg around the trend (water, salt, glycogen), so the trend is less certain.");
  if (input.planStart && input.planStart > addDays(from, -3) && input.planStart <= to && daysBetween(input.planStart, to) < 21) notes.push("The diet started inside this window. The first 1-2 weeks include water and glycogen loss, so the real fat-loss rate and maintenance are probably lower than the numbers suggest.");
  const recentHigh = diary.slice(-2).some(d => d.status === "complete" && targets.kcal && d.eaten.kcal > targets.kcal * 1.3);
  if (recentHigh) notes.push("A high-calorie day in the last two days can hold a kilo or more of water on the scale for a few days.");

  const tdee = fromData ? fromData.tdee : formula != null ? formula : device;
  const basis = fromData ? "intake_and_weight_trend" : formula != null ? "bmr_and_activity" : device != null ? "device_estimate" : null;
  let confidence = "low"; const why = [];
  if (fromData) {
    const wide = fromData.high - fromData.low > 500, thin = complete.length < N * 0.8;
    confidence = N >= 28 && !wide && !thin ? "high" : "medium";
    if (wide) why.push("the weight trend is noisy"); if (thin) why.push("food logs cover only " + complete.length + " of " + N + " days"); if (N < 28) why.push("the window is under 4 weeks");
    if (formula != null && Math.abs(formula - fromData.tdee) > 0.2 * fromData.tdee) { why.push("the activity-based estimate (" + formula + ") disagrees by more than 20%, which usually means food logging is off or water is moving the scale"); if (confidence === "high") confidence = "medium"; }
  } else if (basis) why.push(basis === "bmr_and_activity" ? "based on a formula, not on your own intake and weight history yet" : "based only on the device's estimate");
  else why.push("not enough data for any estimate");

  // -- balance
  const balance = avgIntake != null && tdee != null ? Math.round(avgIntake - tdee) : null;

  // -- recommendation (never applied)
  let rec = null;
  if (tdee != null && kgNow != null) {
    const maxLoss = 0.01 * kgNow * KCAL_PER_KG / 7;                    // no faster than 1% of body weight a week
    let lo = r50(Math.max(tdee * 0.75, tdee - maxLoss)), hi = r50(tdee * 0.85);
    let floorNote = null;
    if (floor && lo < floor) { lo = floor; floorNote = "The lower end is held at your minimum of " + floor + " kcal."; }
    if (floor && hi < floor) { hi = floor; floorNote = "A 15-25% deficit would fall under your minimum of " + floor + " kcal, so the minimum is the recommendation. More steps, not less food, is the lever from here."; }
    const bmi = person.heightCm ? kgNow / Math.pow(person.heightCm / 100, 2) : null;
    const refKg = bmi != null && bmi > 30 ? 30 * Math.pow(person.heightCm / 100, 2) : kgNow;
    const p = [Math.round(1.8 * refKg), Math.round(2.2 * refKg)], f = [Math.round(0.6 * refKg), Math.round(1.0 * refKg)];
    const pm = (p[0] + p[1]) / 2, fm = (f[0] + f[1]) / 2;
    const c = [Math.max(50, Math.round((lo - 4 * pm - 9 * fm) / 4)), Math.max(50, Math.round((hi - 4 * pm - 9 * fm) / 4))];
    rec = { calories: { low: lo, high: hi }, expected_loss_kg_per_week: { at_low: r2((tdee - lo) * 7 / KCAL_PER_KG), at_high: r2((tdee - hi) * 7 / KCAL_PER_KG) },
      protein_g: { low: p[0], high: p[1] }, fat_g: { low: f[0], high: f[1] }, carbs_g: { low: c[0], high: c[1] }, minimum_calories: floor || null, note: floorNote || undefined };
    method.push("Fat-loss range: 15-25% under maintenance, never faster than 1% of body weight a week" + (floor ? ", never under your minimum of " + floor + " kcal" : "") + ". Protein 1.8-2.2 g per kg" + (refKg !== kgNow ? " of a reference weight (BMI 30)" : "") + " to keep muscle, fat 0.6-1.0 g per kg, carbs fill the rest.");
  }

  // -- the calories for a rate the user asked about (still advice)
  let custom = null;
  if (input.targetLoss > 0 && tdee != null && kgNow != null) {
    const want = r50(tdee - input.targetLoss * KCAL_PER_KG / 7), pct = input.targetLoss / kgNow * 100;
    custom = { asked_loss_kg_per_week: input.targetLoss, calories: floor && want < floor ? floor : want, percent_of_body_weight_per_week: r2(pct),
      note: [floor && want < floor ? "That rate would need about " + want + " kcal, under your minimum of " + floor + " kcal, so the minimum is shown; the rest has to come from activity or a slower pace." : null, pct > 1 ? "Faster than 1% of body weight a week raises the risk of losing muscle." : null].filter(Boolean).join(" ") || undefined };
    if (custom.calories === floor && want < floor) custom.expected_loss_kg_per_week_at_that_intake = r2((tdee - floor) * 7 / KCAL_PER_KG);
  }

  // -- should the current target change? advice only
  const ratePct = perWeek != null && kgNow ? perWeek / kgNow * 100 : null;
  let review = { verdict: "keep", reason: "Not enough reliable data to justify a change. Keep the current target and keep logging." };
  if (trendOk && intakeOk && N >= 14 && ratePct != null) {
    const cur = targets.kcal;
    if (ratePct < -1) review = { verdict: "consider_raising", reason: "The trend is " + r2(perWeek) + " kg a week (" + r2(ratePct) + "% of body weight), faster than 1% a week. That pace risks muscle; eating nearer " + (rec ? rec.calories.high : "maintenance minus 15%") + " kcal would slow it." };
    else if (ratePct > -0.25 && N >= 21 && complete.length >= N * 0.8) review = floor && cur <= floor
      ? { verdict: "keep_at_minimum", reason: "The trend is nearly flat (" + r2(perWeek) + " kg a week) but the target is already at your minimum of " + floor + " kcal. Raise activity (steps) or check that logging is complete, rather than eating less." }
      : { verdict: "consider_lowering", reason: "The trend is nearly flat (" + r2(perWeek) + " kg a week) over " + N + " days with complete logs. A small step down" + (floor ? ", not under " + floor + " kcal," : "") + " or more steps would restart the loss." };
    else if (ratePct > -0.25) review = { verdict: "keep", reason: "The trend looks flat, but with under 3 weeks or incomplete logs that is not enough to change the target. Water can hide two weeks of fat loss." };
    else review = { verdict: "keep", reason: "The trend is " + r2(perWeek) + " kg a week (" + r2(ratePct) + "% of body weight), inside the 0.25-1% a week range that keeps muscle. No change needed." };
  }
  review.current_target = targets.kcal || null; review.changed_anything = false;
  review.how_to_change = "Mizan never changes targets by itself. If the user asks for a specific change, use update_targets, which shows before and after and needs a clear yes.";

  let eating = null;
  if (avgIntake != null && rec) eating = avgIntake < rec.calories.low - 75 ? "below_recommended_range" : avgIntake > rec.calories.high + 75 ? "above_recommended_range" : "within_recommended_range";
  const avgP = avgMacro("p");

  return {
    window: { from, to, days: N, note: "Ends yesterday; today is still being logged." },
    bmr_kcal: bmr,
    tdee: { best_estimate_kcal: tdee, basis, range_kcal: fromData ? { low: fromData.low, high: fromData.high } : null,
      from_intake_and_weight_trend_kcal: fromData ? fromData.tdee : null, from_bmr_and_activity_kcal: formula, device_estimate_kcal: device },
    intake: { average_kcal: avgIntake, average_protein_g: avgP, average_carbs_g: avgMacro("c"), average_fat_g: avgMacro("f"),
      complete_days: complete.length, partial_days_left_out: count("partial"), days_not_logged_left_out: count("not_logged") + count("planned_only"),
      planned_but_not_eaten_kcal_ignored: diary.reduce((s, d) => s + d.plannedKcal, 0) },
    balance: balance == null ? null : { kcal_per_day: balance, meaning: balance < -50 ? "deficit" : balance > 50 ? "surplus" : "about maintenance", implied_change_kg_per_week: r2(balance * 7 / KCAL_PER_KG) },
    weight: { average_7_day_kg: latestAvg, weigh_ins_in_window: ws.length, trend_kg_per_week: trendOk ? r2(perWeek) : null, trend_percent_of_body_weight_per_week: trendOk && ratePct != null ? r2(ratePct) : null,
      trend_uncertainty_kg_per_week: trendOk ? r2(fit.se * 7) : null, method: "least-squares line through the window's weigh-ins; 7-day rolling average for the current weight" },
    activity: { average_steps: avgSteps, days_with_steps: stepVals.length, workouts_per_week: perWk, activity_factor: factor },
    eating_assessment: eating, protein_check: avgP != null && rec ? (avgP >= rec.protein_g.low ? "enough for muscle retention" : avgP >= 1.6 * kgNow ? "adequate (1.6 g per kg or more), below the 1.8-2.2 g per kg aim" : "low for muscle retention while losing fat") : null,
    recommended_fat_loss: rec,
    for_the_rate_you_asked: custom || undefined,
    current_targets: { calories: targets.kcal || null, protein_g_min: targets.proteinMin || null, fat_g: targets.fatLo != null ? { min: targets.fatLo, max: targets.fatHi } : null, carbs_g: targets.carbsLo != null ? { min: targets.carbsLo, max: targets.carbsHi } : null, minimum_calories: floor || null },
    target_review: review,
    confidence: { level: confidence, because: why },
    missing_or_incomplete: missing, notes, methodology: method,
    rules: ["Days without a food log are left out, never counted as zero.", "Planned meals are not counted as eaten.", "Exercise calories are not added to the target or on top of a total burn figure.", "Nothing here changes a target."],
  };
}

// ---- tools ---------------------------------------------------------------------------------------------------------
// h = helpers from account.js: {pickDate, zonedMs, loadPrefs, targetsOf, bad, PLAN}
export function activityTools(h) {
  const byId = docs => Object.fromEntries(docs.map(d => [d.id, d.data || {}]));
  const idRange = (store, col, from, to, limit) => store.query(col, { field: "__name__", from, to, limit: limit || 120, desc: false });
  function window_(a, ctx, def) {
    if (a.from || a.to) {
      const to = a.to ? h.pickDate(a.to, ctx, { future: 0 }) : ctx.today, from = a.from ? h.pickDate(a.from, ctx, { future: 0 }) : addDays(to, -(def - 1));
      if (from > to) throw h.bad("from must be before to");
      if (daysBetween(from, to) > 92) throw h.bad("At most 92 days at a time");
      return { from, to, days: daysBetween(from, to) + 1 };
    }
    const n = a.days === undefined || a.days === null || a.days === "" ? def : +a.days;
    if (!WINDOWS.includes(n)) throw h.bad("days must be 7, 14, 30 or 90");
    return { from: addDays(ctx.today, -(n - 1)), to: ctx.today, days: n };
  }
  async function sharing(store) {
    const d = await store.get("prefs", "activity"); const p = (d && d.data) || {};
    const g = p.granted || {};
    const out = { enabled: !!p.enabled, last_successful_sync: p.lastSyncAt ? new Date(p.lastSyncAt).toISOString() : null, last_error: p.lastError || null,
      main_source: p.source === "merged" ? "Health Connect's own mix" : p.mainSource ? appName(p.mainSource) + (p.source && p.source !== "auto" ? " (chosen in Mizan)" : " (automatic)") : null,
      allowed_on_phone: Object.keys(g).filter(k => g[k] === true), not_allowed_on_phone: Object.keys(g).filter(k => g[k] === false) };
    if (!p.enabled) out.message = "Activity sharing is off for this account, so only the steps and sleep Mizan already had are shown. To switch it on: Mizan > Settings > Account and sync > Activity for ChatGPT.";
    else if (p.lastSyncAt && Date.now() - p.lastSyncAt > 36 * 3600e3) out.message = "The phone last synced more than a day ago. Opening Mizan syncs it.";
    return out;
  }
  async function load(store, from, to, ctx) {
    const [act, days, wk, cardio] = await Promise.all([
      idRange(store, "activity", from, to), idRange(store, "days", from, to),
      store.query("lb_workouts", { field: "start", from: h.zonedMs(from, 0, 0, ctx.tz), to: h.zonedMs(to, 23, 59, ctx.tz) + 59999, limit: 200 }),
      idRange(store, "cardio", from, to),
    ]);
    const workouts = {};
    wk.map(d => d.data).filter(w => w && w.start && w.end).forEach(w => { const d = localDate(w.start, ctx.tz); (workouts[d] = workouts[d] || []).push({ name: w.name || "Workout", minutes: Math.round((w.end - w.start) / 6e4) }); });
    const cardioBy = {};
    cardio.forEach(d => { const s = ((d.data || {}).sessions || []).filter(x => x && (+x.min > 0)); if (s.length) cardioBy[d.id] = s.map(x => ({ kind: x.kind || "cardio", minutes: Math.round(+x.min) })); });
    return { act: byId(act), days: byId(days), workouts, cardio: cardioBy };
  }
  const stepsOf = (L, d) => { const a = L.act[d], s = L.days[d] && L.days[d].steps; return a && num(a.steps) != null ? num(a.steps) : s && num(s.count) != null ? num(s.count) : null; };
  const APPS = { "com.sec.android.app.shealth": "Samsung Health", "com.fitbit.FitbitMobile": "Fitbit", "com.google.android.apps.fitness": "Google Fit", "android": "the phone itself (Android)", "com.google.android.apps.healthdata": "Health Connect", "com.garmin.android.apps.connectmobile": "Garmin Connect", "com.strava": "Strava" };
  const appName = id => APPS[id] || String(id || "");
  const FIELD = { steps: ["steps", v => Math.round(v)], distanceM: ["distance_km", v => r2(v / 1000)], activeKcal: ["active_calories", v => Math.round(v)], totalKcal: ["total_calories_burned", v => Math.round(v)], exerciseMin: ["exercise_minutes", v => Math.round(v)] };
  // One app supplies the day's numbers (a.main). What the other apps recorded is shown beside it, never mixed in.
  function sourcesOf(a) {
    const by = a.by && typeof a.by === "object" ? a.by : null; if (!by) return {};
    const out = {}, other = {}, missing = [];
    Object.keys(FIELD).forEach(k => {
      const m = by[k]; if (!m || typeof m !== "object") return;
      const [label, fmt] = FIELD[k];
      Object.keys(m).forEach(app => { if (app === a.main || num(m[app]) == null) return; (other[label] = other[label] || {})[appName(app)] = fmt(num(m[app])); });
      if (a.main && num(m[a.main]) == null) missing.push(label);
    });
    if (a.main && num(a.totalKcal) != null && ownTotal(a) == null) { missing.push("total_calories_burned"); out.health_connect_calculated_total = Math.round(num(a.totalKcal)); out.health_connect_calculated_total_note = "Health Connect's own calculation, returned identically for several apps. It is not the source app's figure and will not match it."; }
    out.source = a.main ? appName(a.main) : "Health Connect's own mix of apps (each number may come from a different app)";
    if (missing.length) out.not_shared_by_source = missing;
    if (Object.keys(other).length) out.other_apps_recorded = other;
    return out;
  }
  function dayRow(L, d) {
    const a = L.act[d] || {}, wk = L.workouts[d] || [], ca = L.cardio[d] || [];
    const sessions = (Array.isArray(a.sessions) ? a.sessions : []).map(s => ({ type: s.type || "exercise", minutes: num(s.min), source: s.o || undefined }));
    const row = { date: d, steps: stepsOf(L, d), distance_km: num(a.distanceM) != null ? r2(a.distanceM / 1000) : null, active_calories: num(a.activeKcal) != null ? Math.round(a.activeKcal) : null,
      total_calories_burned: ownTotal(a) != null && measured(a) ? Math.round(ownTotal(a)) : null, exercise_minutes: num(a.exerciseMin) != null ? Math.round(a.exerciseMin) : null,
      exercise_sessions: sessions.length ? sessions : undefined, mizan_workouts: wk.length ? wk : undefined, mizan_cardio: ca.length ? ca : undefined,
      training_day: wk.length > 0 || ca.length > 0 || sessions.some(s => s.minutes >= 20) };
    // resting = total minus active, only when one app supplied both (never across apps)
    row.resting_calories = (a.main || !a.by) && row.total_calories_burned != null && row.active_calories != null && row.total_calories_burned > row.active_calories ? row.total_calories_burned - row.active_calories : null;
    Object.assign(row, sourcesOf(a));
    if (!a.by && a.src) row.sources = a.src;
    if (a.at) row.synced_at = new Date(a.at).toISOString();
    return row;
  }
  const hasAny = r => r.steps != null || r.distance_km != null || r.active_calories != null || r.total_calories_burned != null || r.exercise_minutes != null;
  const CAVEAT = "Calories burned come from the watch or phone and are estimates. A value of null means nothing was recorded or the source app does not share it, not zero. Each day's steps, distance, calories and exercise time come from one app ('source'), so apps are never added together or mixed; 'other_apps_recorded' shows what other apps had for comparison only, do not substitute them. total_calories_burned = resting_calories + active_calories (resting is total minus active from the same app). Samsung Health's 'active time' has no Health Connect type, so it cannot be read; exercise_minutes covers recorded exercise sessions only.";

  async function getActivity(store, a, ctx) {
    const w = window_(a, ctx, 14);
    const [L, share] = await Promise.all([load(store, w.from, w.to, ctx), sharing(store)]);
    const rows = datesIn(w.from, w.to).map(d => dayRow(L, d));
    return { from: w.from, to: w.to, days: rows, days_without_any_data: rows.filter(r => !hasAny(r)).map(r => r.date), note: CAVEAT, activity_sharing: share };
  }

  async function getActivitySummary(store, a, ctx) {
    const n = a.days === undefined || a.days === null || a.days === "" ? 30 : +a.days;
    if (!WINDOWS.includes(n)) throw h.bad("days must be 7, 14, 30 or 90");
    const to = ctx.today, from = addDays(to, -(n - 1)), prevFrom = n <= 30 ? addDays(from, -n) : from;
    const [L, share] = await Promise.all([load(store, prevFrom, to, ctx), sharing(store)]);
    const rows = datesIn(from, to).map(d => dayRow(L, d)), prev = n <= 30 ? datesIn(prevFrom, addDays(from, -1)).map(d => dayRow(L, d)) : [];
    const KEYS = [["steps", "steps", 0], ["distance_km", "distance_km", 2], ["active_calories", "active_calories", 0], ["total_calories_burned", "total_calories_burned", 0], ["exercise_minutes", "exercise_minutes", 0]];
    const rnd = (v, dp) => v == null ? null : dp ? r2(v) : Math.round(v);
    // "today" is still filling up, so averages leave it out when other days exist
    const stat = (list, k, dp) => { const vals = list.filter(r => r.date !== ctx.today).map(r => r[k]).filter(v => v != null); return { average: rnd(mean(vals), dp), days_with_data: vals.length, total: vals.length ? rnd(vals.reduce((s, v) => s + v, 0), dp) : null }; };
    const averages = {}, trend = {};
    KEYS.forEach(([k, , dp]) => {
      averages[k] = stat(rows, k, dp);
      const done = rows.filter(r => r.date !== ctx.today && r[k] != null), half = Math.floor(done.length / 2);
      const first = mean(done.slice(0, half).map(r => r[k])), second = mean(done.slice(half).map(r => r[k]));
      const p = stat(prev, k, dp);
      trend[k] = { first_half_average: rnd(first, dp), second_half_average: rnd(second, dp), change_percent: first && second != null && done.length >= 6 ? Math.round((second - first) / first * 100) : null,
        previous_period_average: prev.length ? p.average : undefined, change_vs_previous_period_percent: prev.length && p.average && averages[k].average != null && p.days_with_data >= 3 ? Math.round((averages[k].average - p.average) / p.average * 100) : undefined };
    });
    const split = flag => { const list = rows.filter(r => r.training_day === flag && r.date !== ctx.today); const o = { days: list.length }; KEYS.forEach(([k, , dp]) => { o["average_" + k] = stat(list, k, dp).average; }); return o; };
    const stepDays = rows.filter(r => r.steps != null && r.date !== ctx.today);
    const best = stepDays.slice().sort((x, y) => y.steps - x.steps)[0], low = stepDays.slice().sort((x, y) => x.steps - y.steps)[0];
    const weeks = [];
    if (n >= 14) for (let s = from; s <= to; s = addDays(s, 7)) { const e = addDays(s, 6) > to ? to : addDays(s, 6); const list = rows.filter(r => r.date >= s && r.date <= e); weeks.push({ from: s, to: e, average_steps: stat(list, "steps", 0).average, average_active_calories: stat(list, "active_calories", 0).average, training_days: list.filter(r => r.training_day).length }); }
    return { from, to, days: n, averages, trend, training_days: split(true), rest_days: split(false),
      training_day_means: "a day with a finished Mizan workout, a logged cardio session, or a recorded exercise session of 20 minutes or more",
      highest_step_day: best ? { date: best.date, steps: best.steps } : null, lowest_step_day: low ? { date: low.date, steps: low.steps } : null,
      weeks: weeks.length ? weeks : undefined, days_without_any_data: rows.filter(r => !hasAny(r)).length,
      note: CAVEAT + " Averages use only days that have a value and leave out today, which is still in progress.", activity_sharing: share };
  }

  async function getHealthMetrics(store, a, ctx) {
    const w = window_(a, ctx, 30);
    const [act, days, wts, share, prefs] = await Promise.all([idRange(store, "activity", w.from, w.to), idRange(store, "days", w.from, w.to), idRange(store, "weights", w.from, w.to), sharing(store), h.loadPrefs(store)]);
    const A = byId(act), D = byId(days), W = byId(wts);
    const rows = datesIn(w.from, w.to).map(d => {
      const x = A[d] || {}, day = D[d] || {}, wt = W[d];
      const sleepTyped = num(day.sleep), sleepSrc = day.sleepSrc && day.sleepSrc.source;
      const o = { date: d,
        sleep_hours: sleepTyped != null ? sleepTyped : num(x.sleepH), sleep: hm(sleepTyped != null ? sleepTyped : num(x.sleepH)), sleep_source: sleepTyped != null ? (sleepSrc === "health-connect" ? "health-connect" : sleepSrc === "phone-estimate" ? "estimate from phone use (not measured)" : "typed in Mizan") : num(x.sleepH) != null ? "health-connect" : undefined,
        resting_heart_rate: num(x.restHr) != null ? Math.round(x.restHr) : null,
        heart_rate: num(x.hrAvg) != null ? { average: Math.round(x.hrAvg), lowest: num(x.hrMin), highest: num(x.hrMax) } : null,
        // a typed weigh-in always wins; a Health Connect weight is only shown when the day has none
        weight_kg: wt && num(wt.kg) != null ? +wt.kg : num(x.hcKg) != null ? r1(x.hcKg) : null,
        weight_source: wt && num(wt.kg) != null ? (wt.source === "health-connect" ? "health-connect" : "typed in Mizan") : num(x.hcKg) != null ? "health-connect (not saved as a Mizan weigh-in)" : undefined,
        body_fat_percent: num(x.bodyFatPct) != null ? r1(x.bodyFatPct) : null };
      if (x.src) o.sources = x.src;
      return o;
    }).filter(o => o.sleep_hours != null || o.resting_heart_rate != null || o.heart_rate || o.weight_kg != null || o.body_fat_percent != null);
    const col = k => rows.map(r => r[k]).filter(v => v != null);
    const kgRows = rows.filter(r => r.weight_kg != null).map(r => ({ date: r.date, kg: r.weight_kg }));
    const roll = rolling7(kgRows), lastFat = rows.filter(r => r.body_fat_percent != null).pop(), ans = (prefs.goalSetup && prefs.goalSetup.answers) || {};
    return { from: w.from, to: w.to, days: rows,
      summary: { average_sleep_hours: col("sleep_hours").length ? r2(mean(col("sleep_hours"))) : null, average_sleep: col("sleep_hours").length ? hm(mean(col("sleep_hours"))) : null, nights_with_sleep: col("sleep_hours").length,
        average_resting_heart_rate: col("resting_heart_rate").length ? Math.round(mean(col("resting_heart_rate"))) : null,
        average_heart_rate: rows.filter(r => r.heart_rate).length ? Math.round(mean(rows.filter(r => r.heart_rate).map(r => r.heart_rate.average))) : null,
        weight_7_day_average_kg: roll.length ? roll[roll.length - 1].avg7 : null, weigh_ins: kgRows.length,
        latest_body_fat_percent: lastFat ? { date: lastFat.date, value: lastFat.body_fat_percent } : null,
        waist_cm: num(ans.waistCm) != null ? { value: +ans.waistCm, measured: ans.waistAt || null } : null },
      not_available: ["Resting heart rate and body fat appear only if a watch or scale writes them to Health Connect."],
      note: "null or a missing day means nothing was recorded. Body fat from scales and watches is an estimate (bio-impedance) and moves with hydration; read the trend, not single values.", activity_sharing: share };
  }

  async function getEnergyBalance(store, a, ctx) {
    const n = a.days === undefined || a.days === null || a.days === "" ? 30 : +a.days;
    if (!WINDOWS.includes(n)) throw h.bad("days must be 7, 14, 30 or 90");
    const to = addDays(ctx.today, -1), from = addDays(ctx.today, -n);
    const [L, wts, prefs, share] = await Promise.all([load(store, from, to, ctx), idRange(store, "weights", addDays(from, -7), to, 200), h.loadPrefs(store), sharing(store)]);
    const { t, floor, profile } = h.targetsOf(prefs);
    const ans = (prefs.goalSetup && prefs.goalSetup.answers) || {};
    const steps = {}; datesIn(from, to).forEach(d => { const s = stepsOf(L, d); if (s != null) steps[d] = s; });
    const out = energyBalance({ today: ctx.today, days: n,
      weights: wts.map(d => ({ date: d.data.date || d.id, kg: +d.data.kg, source: d.data.source || "manual" })),
      food: L.days, activity: L.act, steps, workoutDates: Object.keys(L.workouts).concat(Object.keys(L.cardio)),
      person: { sex: ans.sex, age: num(ans.age) != null ? +ans.age : num(profile.age), heightCm: num(ans.heightCm) != null ? +ans.heightCm : num(profile.heightCm) },
      targetLoss: a.target_loss_kg_per_week === undefined || a.target_loss_kg_per_week === null || a.target_loss_kg_per_week === "" ? null : (() => { const v = +a.target_loss_kg_per_week; if (!(v >= 0.1 && v <= 1.5)) throw h.bad("target_loss_kg_per_week must be between 0.1 and 1.5"); return v; })(),
      targets: t, floor, planStart: (prefs.goalSetup && prefs.goalSetup.at ? String(prefs.goalSetup.at).slice(0, 10) : null) || profile.start || h.PLAN.start });
    out.activity_sharing = share;
    return out;
  }

  const DAYS_D = "How many days back from today: 7, 14, 30 or 90.";
  const days = { type: "number", enum: WINDOWS, description: DAYS_D };
  const S = properties => ({ type: "object", properties, required: [], additionalProperties: false });
  const str = d => ({ type: "string", description: d });
  return [
    { name: "get_activity", title: "Daily activity", description: "Day-by-day activity from the phone and watch (Samsung Health through Health Connect): steps, distance, resting, active and total calories burned, exercise sessions and minutes, plus Mizan workouts and cardio. Every number of a day comes from one source app, named in 'source'; what that app does not share is null and listed in not_shared_by_source (say so, never fill it from another app). Give days (7, 14, 30, 90) or a from/to range of up to 92 days. Calories burned are device estimates.", inputSchema: S({ days, from: str("YYYY-MM-DD"), to: str("YYYY-MM-DD") }), run: getActivity },
    { name: "get_activity_summary", title: "Activity averages and trends", description: "Averages, totals and trends for the last 7, 14, 30 or 90 days: steps, distance, calories burned, exercise minutes, training days versus rest days, weekly breakdown, change against the period before. Use this for questions like 'how many steps did I average'.", inputSchema: S({ days }), run: getActivitySummary },
    { name: "get_health_metrics", title: "Sleep, heart rate, weight and body composition", description: "Sleep (say it in hours and minutes, the 'sleep' text, not decimals), resting and average heart rate, body weight (typed weigh-ins first) and body fat percentage per day, with averages. Only what the user allowed on their phone; missing values are null.", inputSchema: S({ days, from: str("YYYY-MM-DD"), to: str("YYYY-MM-DD") }), run: getHealthMetrics },
    { name: "get_energy_balance", title: "Maintenance calories and energy balance", description: "Works out BMR (Mifflin-St Jeor), maintenance calories (TDEE) from actual food intake and the weight trend when there is enough data (otherwise from BMR and activity), average intake, deficit or surplus, weekly weight trend, a recommended fat-loss calorie range with protein, carb and fat targets, whether the current target should change, a confidence level and what data is missing. This is also the adaptive calorie calculator: it uses the user's real history, not a formula alone, when there is enough of it. Use it for 'what is my maintenance', 'how much should I eat to lose fat', 'am I eating too much or too little', 'should my target change'. It only recommends: always explain the method and uncertainty it returns, and never call update_targets unless the user then asks for a specific change.", inputSchema: S({ days, target_loss_kg_per_week: { type: "number", description: "Optional: a weight-loss pace the user asks about (0.1 to 1.5 kg a week); the answer adds the calories for it." } }), run: getEnergyBalance },
  ];
}
