/* Coaching tools for the ChatGPT plugin (Aziz, Dec 8 2026): nutrition averages, cardio, strength progress, a
 * homemade-recipe calculator, restaurant meals, supplements, body measurements, a weekly review and meal
 * suggestions. They expose data Mizan already keeps and write the app's own document shapes:
 *
 *   recipes/{id}        modules/recipes: {id, name, servings, batchG, notes, ingredients:[{id, name, recId, amountText,
 *                       qty:{g}, base:{qty, nutrients}, nutrients:{kcal,p,c,f}, unknown:[], est}], created, updated}
 *   barcodes/rest-…     a personal food (same shape as save_custom_food) + restaurant:{name, platform, price, currency,
 *                       nutritionSource, verified, verifiedAt, sourceUrl, note}; est:true when the numbers are an estimate
 *   days/{date}.supps   {creatine|d3|omega|mag|custom: bool} + suppLog {key:{at}};  prefs/main.suppPlan {key:{name,dose,time,with,on}}
 *   cardio/{date}       modules/cardio sessions;  markers/{id} modules/health-markers;  lb_workouts
 *
 * Rules: averages use complete food days only; estimates are always labelled; nothing here changes a calorie or
 * macro target; every write is checked field by field and replacing or deleting asks first.
 */
import StrengthAnalytics from "../../modules/strength-analytics/strength-analytics.js";
import { err, localDate } from "./core.js";
import { diaryOf, energyBalance, rolling7, hm } from "./activity.js";

const r1 = v => Math.round(+v * 10) / 10;
const r2 = v => Math.round(+v * 100) / 100;
const num = v => typeof v === "number" && Number.isFinite(v) ? v : (typeof v === "string" && v !== "" && Number.isFinite(+v) ? +v : null);
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
const datesIn = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };
const slug = s => String(s || "").toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const rid = () => Math.random().toString(36).slice(2, 9);
const WINDOWS = [7, 14, 30, 90];

export const SUPPS = {   // modules/supps-drinks defaults; a test keeps them equal
  creatine: { name: "Creatine", dose: "5 g", time: "14:00", with: "with Meal 1", on: true },
  d3: { name: "Vitamin D3", dose: "4,000 IU (2 caps)", time: "20:30", with: "with Meal 2 (needs fat)", on: true },
  omega: { name: "Omega-3", dose: "1 capsule", time: "20:30", with: "with Meal 2", on: true },
  mag: { name: "Magnesium", dose: "1 capsule", time: "22:30", with: "before bed", on: true },
};
const SUPP_WORDS = [[/creatin/i, "creatine"], [/vit(amin)?\.?\s*d|^d3$|d-?3/i, "d3"], [/omega|fish\s*oil|\bepa\b|\bdha\b/i, "omega"], [/magnes|^mag$/i, "mag"]];
const EFFORT = { 1: "easy", 2: "steady", 3: "hard" };
const KIND_WORDS = { stairmaster: "stairs", "stair master": "stairs", stair: "stairs", stairs: "stairs", "stair climber": "stairs", treadmill: "treadmill", walk: "walk", walking: "walk", run: "run", running: "run", bike: "bike", cycling: "bike", elliptical: "elliptical", rower: "rower", rowing: "rower" };

/** Pure: totals of a recipe doc and its portions. */
export function recipeNumbers(rec) {
  const t = (rec.ingredients || []).reduce((a, i) => ({ kcal: a.kcal + (+i.nutrients.kcal || 0), p: a.p + (+i.nutrients.p || 0), c: a.c + (+i.nutrients.c || 0), f: a.f + (+i.nutrients.f || 0) }), { kcal: 0, p: 0, c: 0, f: 0 });
  const out = m => ({ calories: Math.round(t.kcal * m), protein: r1(t.p * m), carbs: r1(t.c * m), fat: r1(t.f * m) });
  const raw = (rec.ingredients || []).reduce((s, i) => s + (i.qty && +i.qty.g > 0 ? +i.qty.g : 0), 0);
  return { whole_recipe: out(1), per_serving: out(1 / (rec.servings > 0 ? rec.servings : 1)), servings: rec.servings || 1,
    cooked_weight_g: rec.batchG || null, per_100_g_cooked: rec.batchG ? out(100 / rec.batchG) : null, serving_weight_g: rec.batchG ? Math.round(rec.batchG / (rec.servings || 1)) : null,
    raw_ingredient_weight_g: Math.round(raw), portion: g => rec.batchG ? Object.assign({ grams: g }, out(g / rec.batchG)) : null };
}

// h = helpers from account.js: {pickDate, zonedMs, loadPrefs, targetsOf, bad, PLAN, change, clean, numIn, exerciseBook, run}
export function coachTools(h) {
  const byId = docs => Object.fromEntries(docs.map(d => [d.id, d.data || {}]));
  const idRange = (store, col, from, to, limit) => store.query(col, { field: "__name__", from, to, limit: limit || 120, desc: false });
  const pickDays = (a, def) => { const n = a.days === undefined || a.days === null || a.days === "" ? def : +a.days; if (!WINDOWS.includes(n)) throw h.bad("days must be 7, 14, 30 or 90"); return n; };
  const macros = (a, label) => ({ kcal: Math.round(h.numIn(a.calories, 0, 20000, label + " calories")), p: r1(h.numIn(a.protein, 0, 2000, label + " protein", { optional: true }) || 0), c: r1(h.numIn(a.carbs, 0, 3000, label + " carbs", { optional: true }) || 0), f: r1(h.numIn(a.fat, 0, 2000, label + " fat", { optional: true }) || 0) });

  // ---- 1. nutrition ------------------------------------------------------------------------------------------------
  async function getNutritionSummary(store, a, ctx) {
    const n = pickDays(a, 30), to = ctx.today, from = addDays(to, -(n - 1));
    const [days, prefs] = await Promise.all([idRange(store, "days", from, to), h.loadPrefs(store)]);
    const D = byId(days), { t } = h.targetsOf(prefs);
    const rows = datesIn(from, to).map(d => { const x = diaryOf(D[d], t.kcal); return { date: d, diary: d === ctx.today && x.status !== "not_logged" ? "today_in_progress" : x.status, calories: x.eatenRows ? x.eaten.kcal : null, protein: x.eatenRows ? x.eaten.p : null, carbs: x.eatenRows ? x.eaten.c : null, fat: x.eatenRows ? x.eaten.f : null, planned_not_eaten_kcal: x.plannedKcal || undefined, estimated_items: x.estimatedRows || undefined }; });
    const avg = list => { const c = list.filter(r => r.diary === "complete"); const m = k => c.length ? (k === "calories" ? Math.round(mean(c.map(r => r[k]))) : r1(mean(c.map(r => r[k])))) : null;
      return { complete_days: c.length, of_days: list.length, calories: m("calories"), protein: m("protein"), carbs: m("carbs"), fat: m("fat"), days_at_or_over_protein_minimum: t.proteinMin ? c.filter(r => r.protein >= t.proteinMin).length : undefined, days_over_calorie_target: t.kcal ? c.filter(r => r.calories > t.kcal * 1.05).length : undefined }; };
    const weeks = []; for (let e = to; e >= from; e = addDays(e, -7)) { const s = addDays(e, -6) < from ? from : addDays(e, -6); weeks.unshift(Object.assign({ from: s, to: e }, avg(rows.filter(r => r.date >= s && r.date <= e)))); }
    const months = {}; rows.forEach(r => { (months[r.date.slice(0, 7)] = months[r.date.slice(0, 7)] || []).push(r); });
    const count = st => rows.filter(r => r.diary === st).length;
    return { from, to, days: n, averages_complete_days_only: avg(rows), weekly: weeks, monthly: Object.keys(months).sort().map(m => Object.assign({ month: m }, avg(months[m]))),
      diaries: { complete: count("complete"), partial: count("partial"), planned_only: count("planned_only"), not_logged: count("not_logged") },
      daily: n <= 30 ? rows : rows.filter(r => r.diary !== "complete").slice(-40), daily_note: n > 30 ? "For 90 days only the days that are not complete are listed." : undefined,
      targets: { calories: t.kcal, protein_g_min: t.proteinMin, carbs_g: { min: t.carbsLo, max: t.carbsHi }, fat_g: { min: t.fatLo, max: t.fatHi } },
      rule: "A day counts as complete with 2 or more eaten items and at least half the calorie target. Partial, planned-only and unlogged days are left out of every average; they are never counted as zero." };
  }

  // ---- 2. cardio ---------------------------------------------------------------------------------------------------
  async function getCardio(store, a, ctx) {
    const n = pickDays(a, 30), to = ctx.today, from = addDays(to, -(n - 1));
    const kind = a.kind ? KIND_WORDS[String(a.kind).toLowerCase().trim()] : null;
    if (a.kind && !kind) throw h.bad("kind must be one of treadmill, stairmaster, walk, run, bike, elliptical, rower");
    const docs = await idRange(store, "cardio", from, to);
    const sessions = [];
    docs.forEach(d => ((d.data || {}).sessions || []).forEach(s => { if (!s || (kind && s.kind !== kind)) return;
      sessions.push({ date: d.id, kind: s.kind === "stairs" ? "stairmaster / stair climber" : s.kind || "cardio", minutes: num(s.min), speed_kmh: num(s.speed), incline_percent: num(s.incline),
        distance_km: num(s.km), distance_is_calculated: s.kmCalc ? true : undefined, avg_heart_rate: num(s.hrAvg), max_heart_rate: num(s.hrMax), intensity: EFFORT[s.effort] || null,
        calories: num(s.kcal), calories_source: num(s.kcal) != null ? (s.kcalSrc === "est" ? "estimate from speed, incline and body weight" : "the machine's number") : undefined, _kind: s.kind || "cardio" }); }));
    const kinds = {}; sessions.forEach(s => { const k = kinds[s._kind] = kinds[s._kind] || { sessions: 0, minutes: 0, km: 0, speeds: [], inclines: [], hr: [] }; k.sessions++; k.minutes += s.minutes || 0; k.km += s.distance_km || 0; if (s.speed_kmh != null) k.speeds.push(s.speed_kmh); if (s.incline_percent != null) k.inclines.push(s.incline_percent); if (s.avg_heart_rate != null) k.hr.push(s.avg_heart_rate); });
    const by_kind = Object.keys(kinds).map(k => ({ kind: k === "stairs" ? "stairmaster / stair climber" : k, sessions: kinds[k].sessions, total_minutes: Math.round(kinds[k].minutes), total_km: r2(kinds[k].km), average_speed_kmh: kinds[k].speeds.length ? r1(mean(kinds[k].speeds)) : null, average_incline_percent: kinds[k].inclines.length ? r1(mean(kinds[k].inclines)) : null, average_heart_rate: kinds[k].hr.length ? Math.round(mean(kinds[k].hr)) : null }));
    sessions.forEach(s => delete s._kind);
    return { from, to, sessions: sessions.slice(-120), by_kind, total_sessions: sessions.length, total_minutes: Math.round(sessions.reduce((x, s) => x + (s.minutes || 0), 0)), sessions_per_week: r1(sessions.length * 7 / n),
      note: "Only what was typed or recorded in Mizan's Cardio card; null means that field was not recorded. Cardio calories are context only and are never added to the food target." };
  }

  // ---- 3. strength -------------------------------------------------------------------------------------------------
  async function getStrengthProgress(store, a, ctx) {
    const [wk, book, wts, quick, prefs] = await Promise.all([store.query("lb_workouts", { field: "start", limit: 400 }), h.exerciseBook(store), idRange(store, "weights", addDays(ctx.today, -200), ctx.today, 250), idRange(store, "workouts", addDays(ctx.today, -200), ctx.today, 250), h.loadPrefs(store)]);
    const names = {}; book.all.forEach((e, id) => { names[id] = e.name; });
    const { t, profile } = h.targetsOf(prefs);
    const cutStart = profile.start || (prefs.goalSetup && prefs.goalSetup.at ? String(prefs.goalSetup.at).slice(0, 10) : null) || h.PLAN.start;
    const A = StrengthAnalytics.analyze({ lb_workouts: wk.map(d => d.data).filter(w => w && w.start && w.end), workouts: byId(quick), weights: byId(wts) }, { today: ctx.today, names, cutStart, targets: t });
    const want = h.clean(a.exercise, 80).toLowerCase();
    let lifts = A.lifts.filter(l => l.last);
    if (want) { const words = want.split(/[^a-z0-9؀-ۿ]+/).filter(Boolean); lifts = lifts.filter(l => words.every(w => l.name.toLowerCase().includes(w))); if (!lifts.length) return { found: false, message: "No logged sets for an exercise matching '" + want + "'.", exercises_with_history: A.lifts.filter(l => l.last).slice(0, 40).map(l => l.name) }; }
    const liftOut = l => { const prs = l.points.filter(p => p.pr); const set = p => p && p.top ? { date: p.date, weight_kg: r1(p.top.kg), reps: p.top.r, estimated_1rm_kg: r1(p.e1rm), approximate: p.approx || undefined } : null;
      return { exercise: l.name, sessions: l.sessions, best_ever: set(l.best), latest: set(l.last), personal_records: prs.slice(-5).map(p => ({ date: p.date, estimated_1rm_kg: r1(p.e1rm), weight_kg: r1(p.top.kg), reps: p.top.r })),
        change_last_4_weeks_percent: l.change28 ? r1(l.change28.pct) : null, since_diet_start: l.cut ? { percent: r1(l.cut.pct), verdict: l.cut.verdict } : null,
        history: want ? l.points.slice(-20).map(p => ({ date: p.date, sets: p.sets, volume_kg: Math.round(p.volKg), top_set: p.top ? r1(p.top.kg) + " kg x " + p.top.r : null, estimated_1rm_kg: p.e1rm != null ? r1(p.e1rm) : null, pr: p.pr || undefined })) : undefined }; };
    const weekVol = (from, to) => Math.round(A.lifts.reduce((s, l) => s + l.points.filter(p => p.date >= from && p.date <= to).reduce((x, p) => x + p.volKg, 0), 0));
    const weeks = []; for (let i = 7; i >= 0; i--) { const to = addDays(ctx.today, -7 * i), from = addDays(to, -6); const w = (A.weeks || []).find(x => x.to === to); weeks.push({ from, to, training_days: w ? w.sessions : undefined, volume_kg: weekVol(from, to), hard_sets: w ? Math.round(Object.values(w.direct || {}).reduce((s, v) => s + v, 0)) : undefined }); }
    const recentPrs = []; A.lifts.forEach(l => l.points.filter(p => p.pr && p.date >= addDays(ctx.today, -27)).forEach(p => recentPrs.push({ date: p.date, exercise: l.name, estimated_1rm_kg: r1(p.e1rm), set: r1(p.top.kg) + " kg x " + p.top.r })));
    return { lifts: lifts.slice(0, want ? 5 : 15).map(liftOut), personal_records_last_4_weeks: recentPrs.sort((x, y) => x.date < y.date ? 1 : -1).slice(0, 20), weekly_training: weeks,
      strength_during_fat_loss: A.cut ? { diet_start: A.cut.start, lifts_compared: A.cut.lifts, up: A.cut.up, held: A.cut.held, down: A.cut.down, median_change_percent: A.cut.median != null ? r1(A.cut.median) : null, body_weight_change_percent: A.cut.bw ? r1(A.cut.bw.pct) : null, status: A.cut.status, summary: A.cut.text } : null,
      method: "Estimated 1RM is Epley (weight x (1 + reps / 30)) on the best working set of each session; warm-ups are left out; sets over 12 reps are approximate. A PR beats every earlier session. 'down' means more than 5% lower since the diet began. Volume is weight x reps." };
  }

  // ---- 4. recipes --------------------------------------------------------------------------------------------------
  const recipeOut = (r, portions) => { const n = recipeNumbers(r); const o = { id: r.id, name: r.name, servings: n.servings, cooked_weight_g: n.cooked_weight_g, serving_weight_g: n.serving_weight_g, raw_ingredient_weight_g: n.raw_ingredient_weight_g, whole_recipe: n.whole_recipe, per_serving: n.per_serving, per_100_g_cooked: n.per_100_g_cooked,
    ingredients: (r.ingredients || []).map(i => ({ name: i.name, amount: i.amountText, calories: Math.round(i.nutrients.kcal), protein: r1(i.nutrients.p), carbs: r1(i.nutrients.c), fat: r1(i.nutrients.f), estimated: i.est || undefined })), notes: r.notes || undefined };
    if (portions && portions.length) o.portions = n.cooked_weight_g ? portions.map(g => n.portion(g)) : "Portions by weight need the final cooked weight.";
    if ((r.ingredients || []).some(i => i.est)) o.contains_estimates = true;
    return o; };
  const portionList = v => (Array.isArray(v) ? v : v == null ? [] : [v]).map(g => h.numIn(g, 1, 20000, "portion")).slice(0, 8);
  async function saveRecipe(store, a, ctx) {
    const name = h.clean(a.name, 80); if (!name) throw h.bad("name is required");
    const list = Array.isArray(a.ingredients) ? a.ingredients.slice(0, 40) : []; if (!list.length) throw h.bad("Give at least one ingredient with its weight and nutrition");
    const ingredients = list.map((x, i) => { const nm = h.clean(x && x.name, 80); if (!nm) throw h.bad("ingredient " + (i + 1) + " needs a name");
      const g = h.numIn(x.grams, 0.1, 20000, nm + " grams"); let nu = macros(x, nm);
      if (x.per === "100g") nu = { kcal: Math.round(nu.kcal * g / 100), p: r1(nu.p * g / 100), c: r1(nu.c * g / 100), f: r1(nu.f * g / 100) };
      const fromM = nu.p * 4 + nu.c * 4 + nu.f * 9; if (fromM > 0 && Math.abs(fromM - nu.kcal) > Math.max(150, nu.kcal * 0.5)) throw h.bad(nm + ": the macros add up to about " + Math.round(fromM) + " kcal, not " + nu.kcal + ". Check whether the numbers are per 100 g (set per to '100g') or for the whole amount.");
      const qty = { g: r1(g) };
      return { id: rid(), name: nm, recId: null, amountText: r1(g) + " g", qty, base: { qty, nutrients: nu }, nutrients: nu, unknown: [], est: !!x.estimated }; });
    const servings = h.numIn(a.servings, 0.25, 100, "servings", { optional: true }) || 1;
    const batchG = h.numIn(a.cooked_weight_g, 1, 50000, "cooked_weight_g", { optional: true }) || null;
    const id = h.clean(a.id, 60) || slug(name) || "recipe";
    const now = new Date(ctx.now).toISOString();
    const hasOil = ingredients.some(i => /oil|ghee|butter|زيت|سمن/i.test(i.name));
    return h.change(store, "recipes", id, cur => {
      const rec = { id, name, servings, batchG, notes: h.clean(a.notes, 500), ingredients, created: cur && cur.created ? cur.created : now, updated: now };
      const out = recipeOut(rec, portionList(a.portions_g));
      if (!hasOil) out.reminder = "No cooking oil, butter or ghee is listed. If any was used, add it as an ingredient: it is the most common thing left out (about 120 kcal per tablespoon).";
      if (!batchG) out.tip = "Weigh the finished dish and pass cooked_weight_g to get numbers per 100 g and for any portion weight.";
      if (cur && a.confirm !== true) return { skip: true, result: { saved: false, needs_confirmation: true, existing: recipeOut(cur), would_save: out, message: "A recipe with this name already exists. Ask the user to confirm replacing it, then call again with confirm true." } };
      return { doc: rec, result: Object.assign({ saved: true, where: "Mizan > Food > Add food > Saved, under Recipes." }, out) };
    });
  }
  async function getRecipes(store, a) {
    const q = h.clean(a.query, 60).toLowerCase(), all = (await store.list("recipes")).map(d => d.data).filter(r => r && r.name && Array.isArray(r.ingredients));
    const hits = all.filter(r => !q || r.name.toLowerCase().includes(q) || r.id === q);
    const portions = portionList(a.portion_g);
    return { count: hits.length, recipes: hits.slice(0, hits.length <= 3 ? 3 : 25).map(r => hits.length <= 3 ? recipeOut(r, portions) : (({ id, name, servings, per_serving, per_100_g_cooked }) => ({ id, name, servings, per_serving, per_100_g_cooked }))(recipeOut(r))),
      note: hits.length > 3 ? "Ask for one recipe by name to see its ingredients and portions." : undefined, how_to_log: "Use log_food with the portion's numbers and the recipe name." };
  }
  async function removeRecipe(store, a) {
    const id = h.clean(a.id, 60); if (!id) throw h.bad("id is required");
    return h.change(store, "recipes", id, cur => { if (!cur) throw err("not_found", 404, { message: "No recipe with that id" });
      if (a.confirm !== true) return { skip: true, result: { removed: false, needs_confirmation: true, would_remove: { id, name: cur.name }, message: "Ask the user to confirm, then call again with confirm true." } };
      return { remove: true, result: { removed: true, id, name: cur.name } }; });
  }

  // ---- 5. restaurant meals -----------------------------------------------------------------------------------------
  const SOURCES = { restaurant_published: "the restaurant's own published nutrition", delivery_app_listing: "nutrition shown on the delivery app listing (e.g. Talabat)", label: "the printed label", estimate: "an estimate" };
  const restOut = (d, today) => { const r = d.restaurant || {}, g = d.serving && d.serving.g ? d.serving.g : 100, p = d.per100 || {}; const s = k => p[k] == null ? null : k === "kcal" ? Math.round(p[k] * g / 100) : r1(p[k] * g / 100);
    const age = r.verifiedAt ? daysBetween(r.verifiedAt, today) : null;
    return { id: d.code, restaurant: r.name, item: r.item || d.name, ordered_through: r.platform || undefined, price: r.price != null ? r.price : undefined, currency: r.price != null ? r.currency || "KWD" : undefined,
      per_serving: { calories: s("kcal"), protein: s("p"), carbs: s("c"), fat: s("f") }, serving: d.serving ? d.serving.label : undefined,
      nutrition: r.verified ? "VERIFIED" : "ESTIMATE", nutrition_source: SOURCES[r.nutritionSource] || SOURCES.estimate, source_url: r.sourceUrl || undefined, verified_on: r.verified ? r.verifiedAt : undefined,
      warning: !r.verified ? "These numbers are an estimate, not the restaurant's. Say so whenever you use them." : age != null && age > 180 ? "Verified " + age + " days ago; menus and recipes change, so check again." : undefined, note: r.note || undefined }; };
  async function saveRestaurantMeal(store, a, ctx) {
    const restaurant = h.clean(a.restaurant, 60), item = h.clean(a.item, 80); if (!restaurant || !item) throw h.bad("restaurant and item are required");
    const src = a.nutrition_source; if (!SOURCES[src]) throw h.bad("nutrition_source must be one of " + Object.keys(SOURCES).join(", "));
    const nu = macros(a, item), verified = src !== "estimate";
    const g = h.numIn(a.serving_g, 1, 5000, "serving_g", { optional: true });
    const per100 = g ? { kcal: r1(nu.kcal / g * 100), p: r1(nu.p / g * 100), c: r1(nu.c / g * 100), f: r1(nu.f / g * 100) } : nu;
    const code = "rest-" + (slug(restaurant).slice(0, 20) || "x") + "-" + (slug(item).slice(0, 30) || "item");
    const price = h.numIn(a.price, 0, 100000, "price", { optional: true });
    const url = h.clean(a.source_url, 300); if (url && !/^https:\/\//i.test(url)) throw h.bad("source_url must start with https://");
    const verifiedAt = verified ? (a.verified_on ? h.pickDate(a.verified_on, ctx, { future: 0 }) : ctx.today) : null;
    const prod = { code, name: item + " (" + restaurant + ")", brand: restaurant, quantity: "", basis: "g", per100, serving: { g: g || 100, label: h.clean(a.serving_label, 40) || (g ? g + " g" : "1 serving") }, missing: [], derived: false, source: "manual", from: null, at: ctx.today, est: !verified,
      restaurant: { name: restaurant, item, platform: h.clean(a.ordered_through, 30) || null, price: price == null ? null : r2(price), currency: h.clean(a.currency, 6).toUpperCase() || "KWD", nutritionSource: src, verified, verifiedAt, sourceUrl: url || null, note: h.clean(a.note, 200) || null } };
    const cur = await store.get("barcodes", code);
    if (cur && a.confirm !== true) return { saved: false, needs_confirmation: true, existing: restOut(cur.data, ctx.today), would_save: restOut(prod, ctx.today), message: "This restaurant meal is already saved. Ask the user to confirm replacing it, then call again with confirm true." };
    const ok = await store.set("barcodes", code, prod, cur ? { updateTime: cur.updateTime } : { mustNotExist: true });
    if (!ok) throw err("busy", 409, { message: "Mizan was being changed at the same moment. Try again." });
    return Object.assign({ saved: true, where: "It also shows in Mizan under Add food, Search." }, restOut(prod, ctx.today));
  }
  async function getRestaurantMeals(store, a, ctx) {
    const q = h.clean(a.query, 60).toLowerCase().split(/\s+/).filter(Boolean);
    const all = (await store.list("barcodes")).map(d => d.data).filter(d => d && d.restaurant && d.restaurant.name);
    let hits = all.filter(d => q.every(w => (d.name + " " + d.restaurant.name + " " + (d.restaurant.platform || "")).toLowerCase().includes(w)));
    if (a.verified_only === true) hits = hits.filter(d => d.restaurant.verified);
    const maxK = h.numIn(a.max_calories, 0, 20000, "max_calories", { optional: true });
    let out = hits.map(d => restOut(d, ctx.today)); if (maxK != null) out = out.filter(m => m.per_serving.calories != null && m.per_serving.calories <= maxK);
    return { count: out.length, meals: out.slice(0, 40), verified: out.filter(m => m.nutrition === "VERIFIED").length, estimated: out.filter(m => m.nutrition === "ESTIMATE").length,
      note: "VERIFIED means the numbers came from the restaurant, the delivery listing or a label on the date shown. ESTIMATE means they were guessed. When logging an estimate, pass estimated true to log_food." };
  }

  // ---- 6. supplements ----------------------------------------------------------------------------------------------
  const planOf = prefs => { const own = prefs.suppPlan || {}, out = {}; Object.keys(SUPPS).forEach(k => { out[k] = Object.assign({}, SUPPS[k], own[k]); }); Object.keys(own).forEach(k => { if (!out[k] && own[k] && own[k].name) out[k] = Object.assign({ on: true }, own[k]); }); return out; };
  const suppKey = (text, plan) => { const s = h.clean(text, 40); if (!s) throw h.bad("supplement is required"); if (plan[s]) return s; const hit = SUPP_WORDS.find(([re]) => re.test(s)); if (hit) return hit[1];
    const k = Object.keys(plan).find(x => String(plan[x].name).toLowerCase() === s.toLowerCase()); if (k) return k; throw h.bad("Unknown supplement. Known: " + Object.values(plan).map(p => p.name).join(", ")); };
  async function getSupplements(store, a, ctx) {
    const n = pickDays(a, 7), to = ctx.today, from = addDays(to, -(n - 1));
    const [days, prefs] = await Promise.all([idRange(store, "days", from, to), h.loadPrefs(store)]);
    const D = byId(days), plan = planOf(prefs), on = Object.keys(plan).filter(k => plan[k].on !== false);
    const daily = datesIn(from, to).map(d => { const s = (D[d] && D[d].supps) || {}; const o = { date: d }; on.forEach(k => { o[plan[k].name] = s[k] === true; }); o.all_taken = on.length > 0 && on.every(k => s[k] === true); return o; });
    return { from, to, plan: on.map(k => ({ supplement: plan[k].name, dose: plan[k].dose || null, time: plan[k].time || null, taken_with: plan[k].with || null, taken_today: !!((D[to] && D[to].supps) || {})[k], days_taken: daily.filter(x => x[plan[k].name]).length, of_days: n })),
      daily, days_all_taken: daily.filter(x => x.all_taken).length, note: "A day counts as taken only when it was ticked in Mizan (or logged here). Doses are what the user set in Mizan; this is a tracker, not medical advice." };
  }
  async function logSupplement(store, a, ctx) {
    const date = h.pickDate(a.date, ctx, { future: 0 }), prefs = await h.loadPrefs(store), plan = planOf(prefs);
    const names = Array.isArray(a.supplements) && a.supplements.length ? a.supplements : a.supplement ? [a.supplement] : null;
    const keys = names ? [...new Set(names.slice(0, 10).map(x => suppKey(x, plan)))] : Object.keys(plan).filter(k => plan[k].on !== false);
    if (!names && a.all !== true) throw h.bad("Name the supplement, or pass all true to mark every supplement in the plan");
    const taken = a.taken === undefined ? true : !!a.taken;
    return h.change(store, "days", date, day => {
      const d = day || { date, food: [], water: 0, supps: {}, treadmill: false };
      const supps = Object.assign({}, d.supps), log = Object.assign({}, d.suppLog);
      keys.forEach(k => { supps[k] = taken; if (taken) log[k] = { at: ctx.now }; else delete log[k]; });
      const result = { logged: true, date, taken, supplements: keys.map(k => ({ supplement: plan[k].name, dose: plan[k].dose || null })), still_open_today: Object.keys(plan).filter(k => plan[k].on !== false && !supps[k]).map(k => plan[k].name) };
      return day ? { fields: { supps, suppLog: log }, result } : { doc: Object.assign(d, { supps, suppLog: log }), result };
    });
  }
  async function updateSupplement(store, a) {
    const prefs0 = await h.loadPrefs(store), key = suppKey(a.supplement, planOf(prefs0));
    const patch = {}; if (a.dose !== undefined) { patch.dose = h.clean(a.dose, 40); if (!patch.dose) throw h.bad("dose cannot be empty"); }
    if (a.time !== undefined) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(a.time))) throw h.bad("time must look like 20:30"); patch.time = String(a.time); }
    if (a.taken_with !== undefined) patch.with = h.clean(a.taken_with, 60);
    if (a.active !== undefined) patch.on = !!a.active;
    if (!Object.keys(patch).length) throw h.bad("Give a dose, time, taken_with or active");
    return h.change(store, "prefs", "main", cur => { const p = cur || {}, before = planOf(p)[key];
      const suppPlan = Object.assign({}, p.suppPlan, { [key]: Object.assign({}, (p.suppPlan || {})[key], patch) }); const after = Object.assign({}, before, patch);
      const result = { saved: true, supplement: after.name, before: { dose: before.dose, time: before.time, taken_with: before.with, active: before.on !== false }, after: { dose: after.dose, time: after.time, taken_with: after.with, active: after.on !== false } };
      return cur ? { fields: { suppPlan }, result } : { doc: { suppPlan }, result }; });
  }

  // ---- 7. body measurements ----------------------------------------------------------------------------------------
  async function getBodyMeasurements(store, a, ctx) {
    const n = pickDays(a, 90), to = ctx.today, from = addDays(to, -(n - 1));
    const [wts, act, markers, prefs] = await Promise.all([idRange(store, "weights", from, to, 200), idRange(store, "activity", from, to), store.list("markers"), h.loadPrefs(store)]);
    const ws = wts.map(d => ({ date: d.data.date || d.id, kg: +d.data.kg, source: d.data.source === "health-connect" ? "health-connect" : "typed in Mizan" })).filter(w => Number.isFinite(w.kg)).sort((x, y) => x.date < y.date ? -1 : 1);
    const roll = rolling7(ws), { t, profile } = h.targetsOf(prefs), ans = (prefs.goalSetup && prefs.goalSetup.answers) || {};
    const series = (re, unitRe) => { const out = []; markers.map(d => d.data).filter(m => m && re.test(m.name || "") && m.kind !== "bp" && (!unitRe || unitRe.test(m.unit || ""))).forEach(m => (m.entries || []).forEach(e => { if (e && e.date >= from && e.date <= to && num(e.v) != null) out.push({ date: e.date, value: +e.v, unit: m.unit || "", source: "typed in Mizan (" + m.name + ")" }); })); return out; };
    const fat = series(/body\s*fat|fat\s*%|bf\b/i).concat(act.filter(d => num((d.data || {}).bodyFatPct) != null).map(d => ({ date: d.id, value: r1(d.data.bodyFatPct), unit: "%", source: "health-connect" }))).sort((x, y) => x.date < y.date ? -1 : 1);
    const waist = series(/waist/i); if (num(ans.waistCm) != null && ans.waistAt && ans.waistAt >= from) waist.push({ date: String(ans.waistAt).slice(0, 10), value: +ans.waistCm, unit: "cm", source: "goal questions" });
    waist.sort((x, y) => x.date < y.date ? -1 : 1);
    const ends = list => list.length ? { first: list[0], latest: list[list.length - 1], change: list.length > 1 ? r1(list[list.length - 1].value - list[0].value) : null, readings: list.length } : null;
    const others = markers.map(d => d.data).filter(m => m && m.name && !/waist|body\s*fat|fat\s*%/i.test(m.name) && Array.isArray(m.entries) && m.entries.length).map(m => { const e = m.entries.slice().sort((x, y) => x.date < y.date ? -1 : 1).pop(); return { name: m.name, latest: m.kind === "bp" ? e.v + "/" + e.v2 : e.v, unit: m.unit || "", date: e.date }; }).slice(0, 20);
    const height = num(ans.heightCm), lastWaist = waist.length ? waist[waist.length - 1].value : null;
    return { from, to,
      weight: { weigh_ins: ws.slice(-90), latest: ws[ws.length - 1] || null, average_7_day_kg: roll.length ? roll[roll.length - 1].avg7 : null, average_7_day_at_start_kg: roll.length ? roll[Math.min(6, roll.length - 1)].avg7 : null,
        change_in_window_kg: roll.length > 7 ? r1(roll[roll.length - 1].avg7 - roll[Math.min(6, roll.length - 1)].avg7) : null, start_weight_kg: num(profile.startKg), goal_weight_kg: t.goalKg || null },
      body_fat_percent: fat.length ? Object.assign(ends(fat), { readings_list: fat.slice(-30) }) : null,
      waist_cm: waist.length ? Object.assign(ends(waist), { readings_list: waist.slice(-30), waist_to_height: height && lastWaist ? r2(lastWaist / height) : null }) : null,
      other_measurements: others.length ? others : undefined,
      not_available: [!fat.length ? "No body fat readings: none typed in Mizan (Progress > Health markers) and none from a scale or watch through Health Connect." : null, !waist.length ? "No waist measurements typed in Mizan." : null].filter(Boolean),
      note: "Weight change uses 7-day averages, not single weigh-ins. Body fat from scales and watches is an estimate; read the trend." };
  }

  // ---- 8. weekly review --------------------------------------------------------------------------------------------
  async function getWeeklyReview(store, a, ctx) {
    const end = a.week_ending ? h.pickDate(a.week_ending, ctx, { future: 0 }) : addDays(ctx.today, -1), start = addDays(end, -6), prevStart = addDays(start, -7);
    const tctx = Object.assign({}, ctx, { now: Date.parse(addDays(end, 1) + "T09:00:00Z"), today: addDays(end, 1) });   // the tools below see "end" as yesterday
    const [days, act, cardio, wts, prefs, strength, energy] = await Promise.all([idRange(store, "days", prevStart, end), idRange(store, "activity", prevStart, end), idRange(store, "cardio", prevStart, end), idRange(store, "weights", addDays(prevStart, -7), end, 60), h.loadPrefs(store),
      getStrengthProgress(store, {}, tctx), h.run("get_energy_balance")(store, { days: 30 }, tctx)]);
    const D = byId(days), A = byId(act), C = byId(cardio), { t, floor } = h.targetsOf(prefs), plan = planOf(prefs);
    const wk = datesIn(start, end), pw = datesIn(prevStart, addDays(start, -1));
    const diary = wk.map(d => Object.assign({ date: d }, diaryOf(D[d], t.kcal))), comp = diary.filter(x => x.status === "complete");
    const stepsOf = d => A[d] && num(A[d].steps) != null ? +A[d].steps : D[d] && D[d].steps && num(D[d].steps.count) != null ? +D[d].steps.count : null;
    const avgOf = (list, f) => { const v = list.map(f).filter(x => x != null); return v.length ? mean(v) : null; };
    const steps = avgOf(wk, stepsOf), stepsPrev = avgOf(pw, stepsOf), sleep = avgOf(wk, d => D[d] && num(D[d].sleep) != null ? +D[d].sleep : A[d] && num(A[d].sleepH) != null ? +A[d].sleepH : null);
    const cs = list => list.reduce((acc, d) => { ((C[d] || {}).sessions || []).forEach(s => { if (s && +s.min > 0) { acc.sessions++; acc.minutes += +s.min; } }); return acc; }, { sessions: 0, minutes: 0 });
    const cw = cs(wk), cp = cs(pw);
    const ws = wts.map(d => ({ date: d.data.date || d.id, kg: +d.data.kg })).filter(w => Number.isFinite(w.kg)).sort((x, y) => x.date < y.date ? -1 : 1);
    const avgKg = (f, e) => { const v = ws.filter(w => w.date >= f && w.date <= e).map(w => w.kg); return v.length >= 2 ? r2(mean(v)) : null; };
    const kgNow = avgKg(start, end), kgPrev = avgKg(prevStart, addDays(start, -1));
    const on = Object.keys(plan).filter(k => plan[k].on !== false), suppDays = wk.filter(d => on.length && on.every(k => ((D[d] || {}).supps || {})[k] === true)).length;
    const lastWk = strength.weekly_training[strength.weekly_training.length - 1], prevWk = strength.weekly_training[strength.weekly_training.length - 2];
    const prs = strength.personal_records_last_4_weeks.filter(p => p.date >= start && p.date <= end);
    const stepGoal = num((prefs || {}).stepGoal) || 10000, avgK = comp.length ? Math.round(mean(comp.map(x => x.eaten.kcal))) : null, avgP = comp.length ? r1(mean(comp.map(x => x.eaten.p))) : null;
    const recs = []; const rec = (area, advice, because) => recs.push({ area, advice, because });
    if (comp.length < 5) rec("logging", "Log every meal on at least 6 days next week. Everything else in this review depends on it.", comp.length + " of 7 days had a complete food log.");
    if (avgP != null && t.proteinMin && avgP < t.proteinMin - 5) rec("protein", "Bring protein up to " + t.proteinMin + " g a day; add one protein serving to the lowest meal.", "Average " + avgP + " g on logged days against a minimum of " + t.proteinMin + " g.");
    if (avgK != null && t.kcal && avgK > t.kcal * 1.07) rec("calories", "Average intake was over the target. Look at the highest day first rather than cutting every day.", "Average " + avgK + " kcal against a target of " + t.kcal + ".");
    if (avgK != null && floor && avgK < floor - 100) rec("calories", "Average intake was under your minimum of " + floor + " kcal. Eating that little risks muscle and training quality; eat up to the target.", "Average " + avgK + " kcal on logged days.");
    if (steps != null && steps < stepGoal * 0.85) rec("activity", "Add a 15-20 minute walk on the lowest days to get nearer " + stepGoal.toLocaleString("en-US") + " steps.", "Average " + Math.round(steps).toLocaleString("en-US") + " steps a day" + (stepsPrev ? " (" + Math.round(stepsPrev).toLocaleString("en-US") + " the week before)." : "."));
    if (sleep != null && sleep < 6.5) rec("sleep", "Aim for 7 hours or more; short sleep raises hunger and holds water on the scale.", "Average " + hm(sleep) + " a night.");
    if (lastWk && lastWk.volume_kg === 0) rec("strength", "No lifting was logged this week. Keeping the lifts going is what protects muscle during fat loss.", "0 kg of logged volume.");
    else if (strength.strength_during_fat_loss && strength.strength_during_fat_loss.status === "down") rec("strength", "Several lifts are down since the diet began. Check sleep, protein and pre-workout food before changing the programme.", strength.strength_during_fat_loss.summary);
    if (on.length && suppDays < 5) rec("supplements", "Tie the supplements to a meal you never skip.", "All supplements were ticked on " + suppDays + " of 7 days.");
    const tr = energy.target_review; if (tr && tr.verdict !== "keep") rec("calorie target", tr.reason + " Nothing was changed; the user decides.", "30-day energy balance, confidence " + energy.confidence.level + ".");
    if (!recs.length) rec("overall", "Keep going exactly as you are.", "Logging, protein, activity and the weight trend are all on plan.");
    return { week: { from: start, to: end },
      nutrition: { complete_days: comp.length, partial_days: diary.filter(x => x.status === "partial").length, days_not_logged: diary.filter(x => x.status === "not_logged" || x.status === "planned_only").length, average_calories: avgK, average_protein_g: avgP, average_carbs_g: comp.length ? r1(mean(comp.map(x => x.eaten.c))) : null, average_fat_g: comp.length ? r1(mean(comp.map(x => x.eaten.f))) : null, calorie_target: t.kcal, protein_minimum_g: t.proteinMin },
      activity: { average_steps: steps != null ? Math.round(steps) : null, previous_week_average_steps: stepsPrev != null ? Math.round(stepsPrev) : null, step_goal: stepGoal, average_active_calories: (v => v != null ? Math.round(v) : null)(avgOf(wk, d => A[d] && num(A[d].activeKcal) != null ? +A[d].activeKcal : null)) },
      cardio: { sessions: cw.sessions, minutes: Math.round(cw.minutes), previous_week_sessions: cp.sessions, previous_week_minutes: Math.round(cp.minutes) },
      strength: { training_days: lastWk ? lastWk.training_days : null, volume_kg: lastWk ? lastWk.volume_kg : null, previous_week_volume_kg: prevWk ? prevWk.volume_kg : null, personal_records: prs, during_fat_loss: strength.strength_during_fat_loss ? strength.strength_during_fat_loss.summary : null },
      sleep: { average_hours: sleep != null ? r2(sleep) : null, average: hm(sleep), nights_recorded: wk.filter(d => (D[d] && num(D[d].sleep) != null) || (A[d] && num(A[d].sleepH) != null)).length },
      weight: { week_average_kg: kgNow, previous_week_average_kg: kgPrev, change_kg: kgNow != null && kgPrev != null ? r2(kgNow - kgPrev) : null, trend_30_days_kg_per_week: energy.weight.trend_kg_per_week, note: "Week-to-week change of the averages still carries water; the 30-day trend is the steadier number." },
      supplements: on.length ? { days_all_taken: suppDays, of_days: 7 } : undefined,
      energy_balance_30_days: { maintenance_kcal: energy.tdee.best_estimate_kcal, basis: energy.tdee.basis, average_intake_kcal: energy.intake.average_kcal, balance: energy.balance, confidence: energy.confidence, target_review: energy.target_review },
      recommendations: recs,
      rules: ["Averages use complete food days only.", "Recommendations are advice; no target or plan was changed.", "Each recommendation names the numbers it rests on."] };
  }

  // ---- 10. meal suggestions ----------------------------------------------------------------------------------------
  async function suggestMeals(store, a, ctx) {
    const date = h.pickDate(a.date, ctx);
    const [day, meals, recipes, lib, recent, prefs] = await Promise.all([h.run("get_day")(store, { date }, ctx), store.list("meals"), store.list("recipes"), store.list("barcodes"), idRange(store, "days", addDays(ctx.today, -30), ctx.today, 40), h.loadPrefs(store)]);
    // Fixed foods this account took off its list in Mizan (prefs/main.autoFoodsRetired, e.g. "adonis") are not suggested again.
    const gone = Object.keys((prefs && prefs.autoFoodsRetired) || {}).filter(id => !((prefs.autoFoods || {})[id]) && /^[a-z0-9-]{3,30}$/.test(id));
    const left = h.numIn(a.meals_left, 1, 5, "meals_left", { optional: true }) || 1;
    const timing = ["before_workout", "after_workout", "none"].includes(a.workout_timing) ? a.workout_timing : "none";
    const avoid = (Array.isArray(a.avoid) ? a.avoid : []).slice(0, 15).map(x => h.clean(x, 30).toLowerCase()).filter(Boolean);
    const rem = { kcal: day.remaining.calories, p: day.remaining.protein_g_to_minimum, c: day.remaining.carbs_g, f: day.remaining.fat_g };
    if (rem.kcal < 80) return { date, remaining: day.remaining, suggestions: [], message: "There are " + rem.kcal + " kcal left for " + date + ", so there is nothing sensible to suggest. Low-calorie options: vegetables, a clear soup, a diet drink." };
    const B = { kcal: rem.kcal / left, p: rem.p / left, c: Math.max(0, rem.c) / left, f: Math.max(0, rem.f) / left };
    const freq = {}; recent.forEach(d => ((d.data || {}).food || []).forEach(i => { if (i && i.eaten && i.name) { const k = i.name.toLowerCase(); freq[k] = freq[k] || { n: 0, row: i }; freq[k].n++; freq[k].row = i; } }));
    const cand = [], seen = new Set();
    const add = (name, kind, nu, o) => { const k = name.toLowerCase(); if (seen.has(k) || gone.some(id => k.includes(id)) || !(nu.kcal > 20) || avoid.some(w => k.includes(w))) return; seen.add(k); cand.push(Object.assign({ name, kind, kcal: +nu.kcal, p: +nu.p || 0, c: +nu.c || 0, f: +nu.f || 0, times: (freq[k] || { n: 0 }).n }, o)); };
    meals.map(d => d.data).filter(m => m && m.name && Array.isArray(m.items)).map(m => gone.length ? Object.assign({}, m, { items: m.items.filter(i => !(i && gone.some(id => String(i.name || "").toLowerCase().includes(id)))) }) : m).forEach(m => add(m.name, "saved meal", m.items.reduce((s, i) => ({ kcal: s.kcal + (+i.kcal || 0), p: s.p + (+i.p || 0), c: s.c + (+i.c || 0), f: s.f + (+i.f || 0) }), { kcal: 0, p: 0, c: 0, f: 0 }), { unit: "meal", times: +m.uses || 0, est: m.items.some(i => i.est) }));
    recipes.map(d => d.data).filter(r => r && r.name && Array.isArray(r.ingredients) && r.ingredients.length).forEach(r => { const n = recipeNumbers(r).per_serving; add(r.name, "your recipe", { kcal: n.calories, p: n.protein, c: n.carbs, f: n.fat }, { unit: "serving", grams: r.batchG ? Math.round(r.batchG / (r.servings || 1)) : null, est: r.ingredients.some(i => i.est) }); });
    lib.map(d => d.data).filter(d => d && d.name && d.per100 && d.serving && d.serving.g).forEach(d => { const g = d.serving.g, p = d.per100; add(d.name, d.restaurant ? "restaurant meal" : "your food", { kcal: (p.kcal || 0) * g / 100, p: (p.p || 0) * g / 100, c: (p.c || 0) * g / 100, f: (p.f || 0) * g / 100 }, { unit: d.restaurant ? "order" : "serving", grams: d.restaurant ? null : g, est: !!d.est, fixed: !!d.restaurant }); });
    Object.values(freq).sort((x, y) => y.n - x.n).slice(0, 40).forEach(x => add(x.row.name, "logged recently", { kcal: x.row.kcal, p: x.row.p, c: x.row.c, f: x.row.f }, { unit: "as last logged", est: !!x.row.est }));
    const already = new Set((day.food || []).map(i => i.name.toLowerCase()));
    const pool = cand.map(c => Object.assign(c, { rank: c.times * 2 + (c.p * 4 / c.kcal) * 10 - (already.has(c.name.toLowerCase()) ? 3 : 0) })).sort((x, y) => y.rank - x.rank).slice(0, 28);
    const MULT = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const parts = pool.flatMap(c => (c.fixed || c.kind === "saved meal" ? [1] : MULT).map(m => ({ c, m, kcal: c.kcal * m, p: c.p * m, cc: c.c * m, f: c.f * m })));
    const score = t => { if (t.kcal > B.kcal * 1.03 + 15) return null;
      let s = Math.abs(B.kcal - t.kcal) / B.kcal * 2 + Math.max(0, B.p - t.p) / Math.max(20, B.p) * 3 + Math.max(0, t.f - Math.max(B.f, 10)) / 20;
      if (timing === "before_workout") s += Math.max(0, t.f - 15) / 10 + Math.max(0, 30 - t.cc) / 30;
      if (timing === "after_workout") s += Math.max(0, 30 - t.p) / 15 + Math.max(0, 30 - t.cc) / 60;
      return s; };
    const combos = [];
    const tot = list => list.reduce((s, x) => ({ kcal: s.kcal + x.kcal, p: s.p + x.p, cc: s.cc + x.cc, f: s.f + x.f }), { kcal: 0, p: 0, cc: 0, f: 0 });
    parts.forEach(x => { const s = score(tot([x])); if (s != null) combos.push({ s, list: [x] }); });
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { if (parts[i].c === parts[j].c) continue; const t = tot([parts[i], parts[j]]); if (t.kcal > B.kcal * 1.03 + 15) continue; const s = score(t); if (s != null) combos.push({ s: s + 0.05, list: [parts[i], parts[j]] }); }
    combos.sort((x, y) => x.s - y.s);
    const picked = [], usedKeys = new Set();
    for (const co of combos) { const key = co.list.map(x => x.c.name).sort().join("|"); if (usedKeys.has(key)) continue; if (picked.filter(p => p.list.some(x => co.list.some(y => y.c === x.c))).length >= 2) continue; usedKeys.add(key); picked.push(co); if (picked.length >= 5) break; }
    const out = picked.map(co => { const t = tot(co.list);
      return { items: co.list.map(x => ({ food: x.c.name, from: x.c.kind, portion: x.m + " x " + x.c.unit + (x.c.grams ? " (" + Math.round(x.c.grams * x.m) + " g)" : ""), calories: Math.round(x.kcal), protein: r1(x.p), carbs: r1(x.cc), fat: r1(x.f), estimated: x.c.est || undefined })),
        total: { calories: Math.round(t.kcal), protein: r1(t.p), carbs: r1(t.cc), fat: r1(t.f) }, left_for_the_day_after: { calories: Math.round(rem.kcal - t.kcal), protein_to_minimum: r1(Math.max(0, rem.p - t.p)) } }; });
    return { date, remaining: day.remaining, planning_for: { meals_left: left, budget_per_meal: { calories: Math.round(B.kcal), protein: r1(B.p) }, workout_timing: timing }, suggestions: out,
      message: out.length ? undefined : "None of the user's saved meals, recipes, foods or recent items fits what is left. Use search_foods, or suggest generic foods and say that their numbers are estimates.",
      how_it_chose: "Only foods already in the account (saved meals, recipes, personal and restaurant foods, items eaten in the last 30 days, most often eaten first). Portions are scaled to fit the calories left per meal without going over, then ranked by how close they get to the protein still needed" + (timing === "before_workout" ? ", preferring more carbs and little fat before training" : timing === "after_workout" ? ", preferring 30 g or more protein with carbs after training" : "") + ". Mizan has no saved like / dislike list, so 'preference' means what is eaten often; pass avoid to leave foods out.",
      next: "Nothing was logged. When the user picks one, use log_food for each item with the numbers shown." };
  }

  const S = (properties, required) => ({ type: "object", properties, required: required || [], additionalProperties: false });
  const str = d => ({ type: "string", description: d }), numb = d => ({ type: "number", description: d }), bool = d => ({ type: "boolean", description: d });
  const days = d => ({ type: "number", enum: WINDOWS, description: "How many days back from today: 7, 14, 30 or 90. Default " + d + "." });
  const CONFIRM = "Set true only after the user has clearly said yes to the preview from the first call.";
  const ING = { type: "object", properties: { name: str("Ingredient, e.g. 'Chicken breast, raw' or 'Olive oil'"), grams: numb("Weight used, in grams (raw / as added)"), calories: numb("kcal"), protein: numb("g"), carbs: numb("g"), fat: numb("g"), per: { type: "string", enum: ["amount", "100g"], description: "Whether the numbers are for the whole amount used (default) or per 100 g" }, estimated: bool("true when the numbers are a guess, not from a label or database") }, required: ["name", "grams", "calories"], additionalProperties: false };
  return [
    { kind: "read", name: "get_nutrition_summary", title: "Calorie and macro averages", description: "Daily, weekly and monthly averages of calories, protein, carbs and fat for the last 7, 14, 30 or 90 days, with each day's food diary marked complete, partial, planned only or not logged. Averages use complete days only.", inputSchema: S({ days: days(30) }), run: getNutritionSummary },
    { kind: "read", name: "get_cardio", title: "Cardio sessions", description: "Treadmill, StairMaster and other cardio sessions logged in Mizan: duration, speed, incline, distance, heart rate, intensity and calories where recorded, with totals per machine.", inputSchema: S({ days: days(30), kind: str("Only this kind: treadmill, stairmaster, walk, run, bike, elliptical or rower") }), run: getCardio },
    { kind: "read", name: "get_strength_progress", title: "Strength progress", description: "Lifting progress: best and latest sets, estimated 1RM, personal records, weekly training volume, change over 4 weeks and whether strength is holding during fat loss. Give an exercise name for its full history.", inputSchema: S({ exercise: str("Part of an exercise name, e.g. 'bench press'. Leave out for the overview.") }), run: getStrengthProgress },
    { kind: "read", name: "get_recipes", title: "Recipes", description: "The user's homemade recipes with nutrition for the whole dish, per serving, per 100 g cooked and for any portion weight.", inputSchema: S({ query: str("Part of the recipe name"), portion_g: { type: "array", items: { type: "number" }, description: "Portion weights in grams to work out (needs the cooked weight)" } }), run: getRecipes },
    { kind: "write", name: "save_recipe", title: "Save a recipe", description: "Homemade recipe calculator: save a reusable recipe from ingredient weights and their nutrition. Include cooking oil, butter or ghee as ingredients. Give the final cooked weight to get numbers per 100 g and per portion, and the number of servings. Never invent an ingredient's numbers: use search_foods, a label, or mark it estimated. Replacing an existing recipe needs confirm true.", inputSchema: S({ name: str("Recipe name"), ingredients: { type: "array", items: ING }, servings: numb("How many servings the dish makes. Default 1."), cooked_weight_g: numb("Weight of the finished dish in grams, without the pot"), portions_g: { type: "array", items: { type: "number" }, description: "Portion weights to work out now" }, notes: str("Optional"), id: str("Existing recipe id, to replace it"), confirm: bool(CONFIRM) }, ["name", "ingredients"]), run: saveRecipe },
    { kind: "delete", name: "remove_recipe", title: "Delete a recipe", description: "Delete a saved recipe. The first call returns a preview; call again with confirm true after the user agrees.", inputSchema: S({ id: str("Recipe id from get_recipes"), confirm: bool(CONFIRM) }, ["id"]), run: removeRecipe },
    { kind: "read", name: "get_restaurant_meals", title: "Restaurant meals", description: "The user's saved restaurant and delivery meals (including Talabat orders) with price, calories, macros, where the numbers came from and when they were checked. Each is marked VERIFIED or ESTIMATE.", inputSchema: S({ query: str("Restaurant or dish"), verified_only: bool("true to leave estimates out"), max_calories: numb("Only meals at or under this many kcal") }), run: getRestaurantMeals },
    { kind: "write", name: "save_restaurant_meal", title: "Save a restaurant meal", description: "Save a restaurant or delivery meal for reuse, with its price and nutrition. nutrition_source decides whether it is VERIFIED (restaurant_published, delivery_app_listing, label) or an ESTIMATE; only call it verified when the user gave you numbers from that source. Replacing a saved meal needs confirm true.", inputSchema: S({ restaurant: str("Restaurant name"), item: str("Dish or meal name"), calories: numb("kcal per serving / order"), protein: numb("g"), carbs: numb("g"), fat: numb("g"), nutrition_source: { type: "string", enum: Object.keys(SOURCES), description: "Where the numbers came from" }, source_url: str("https link to the source, if there is one"), verified_on: str("YYYY-MM-DD the numbers were checked. Default today."), ordered_through: str("e.g. Talabat, Deliveroo, in person"), price: numb("Price paid"), currency: str("Default KWD"), serving_g: numb("Serving weight in grams, if known"), serving_label: str("e.g. '1 box'"), note: str("Optional"), confirm: bool(CONFIRM) }, ["restaurant", "item", "calories", "nutrition_source"]), run: saveRestaurantMeal },
    { kind: "read", name: "get_supplements", title: "Supplements", description: "The supplement plan (creatine, vitamin D, omega-3, magnesium and any the user added) with dose and time, and which days each was taken.", inputSchema: S({ days: days(7) }), run: getSupplements },
    { kind: "write", name: "log_supplement", title: "Tick a supplement", description: "Mark one or more supplements as taken (or not taken) for a day. Pass all true to mark the whole plan.", inputSchema: S({ supplement: str("e.g. creatine, vitamin D, omega-3, magnesium"), supplements: { type: "array", items: { type: "string" }, description: "Several at once" }, all: bool("true to mark every supplement in the plan"), taken: bool("false to untick. Default true."), date: str("YYYY-MM-DD. Leave out for today.") }), run: logSupplement },
    { kind: "write", name: "update_supplement", title: "Change a supplement's dose or time", description: "Change the dose, reminder time or 'taken with' note of a supplement in the plan, or switch it off. Only when the user asks; this records what they take and is not medical advice.", inputSchema: S({ supplement: str("e.g. creatine"), dose: str("e.g. '5 g' or '2,000 IU'"), time: str("HH:MM, 24-hour"), taken_with: str("e.g. 'with dinner'"), active: bool("false to take it out of the daily list") }, ["supplement"]), run: updateSupplement },
    { kind: "read", name: "get_body_measurements", title: "Body measurements", description: "Weight (7-day averages and change), body fat percentage and waist measurements where the user has them, plus other health markers they track.", inputSchema: S({ days: days(90) }), run: getBodyMeasurements },
    { kind: "read", name: "get_weekly_review", title: "Weekly coaching review", description: "One week's review combining nutrition, activity, cardio, strength, sleep, weight trend and supplements, with recommendations that each name the numbers behind them. Advice only; nothing is changed.", inputSchema: S({ week_ending: str("Last day of the week as YYYY-MM-DD. Default yesterday.") }), run: getWeeklyReview },
    { kind: "read", name: "get_meal_suggestions", title: "Meal suggestions", description: "Suggest meal combinations with exact portions that fit the calories, protein, carbs and fat left for the day, from the user's own saved meals, recipes, foods and recently eaten items, adjusted for training before or after. Nothing is logged.", inputSchema: S({ date: str("YYYY-MM-DD. Leave out for today."), meals_left: numb("How many more meals today, 1-5. Default 1."), workout_timing: { type: "string", enum: ["before_workout", "after_workout", "none"], description: "Is this meal before or after training?" }, avoid: { type: "array", items: { type: "string" }, description: "Foods or words to leave out" } }), run: suggestMeals },
  ];
}
