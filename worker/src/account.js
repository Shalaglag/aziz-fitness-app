/* Mizan account tools: what an outside assistant (the ChatGPT plugin) may read and change in one person's
 * Mizan account. Every tool works through a `store` (worker/src/firestore.js) that talks to Firestore as that
 * person, so the same security rules apply as in the app, and it writes the same document shapes the app writes:
 *
 *   days/{date}.food rows   {id, at, name, slot, kcal, p, c, f, eaten}            (shell: addFoodGuarded)
 *   barcodes/my-<slug>      personal product, source "manual"                     (shell: saveCustomFood)
 *   weights/{date}          {date, kg}
 *   lb_workouts/{id}        {id, name, start, end, notes, exercises:[{exId, unit, notes, sets:[{t,w,r,done}]}], updated}
 *   lb_templates/{id}       {id, name, folder, order, notes, exercises:[{exId, unit, notes, sets:[{t,w,r}]}]}
 *   lb_exercises/{id}       custom exercise {id, name, part, cat, custom:true}
 *   prefs/main.profile      "Your numbers" {cutKcal, protein, fat, goalKg, maintenance, ...}  (AppTargets)
 *
 * Rules kept here: text from the assistant is untrusted (every field is checked and clamped); nothing is deleted
 * or overwritten without confirm:true (the first call answers with a preview); a repeated entry is held back
 * unless allow_duplicate:true; calories are never set under the app's floor, and no exercise calories are
 * ever added to a day's target.
 */
import AppTargets from "../../modules/app-targets/app-targets.js";
import EXERCISES from "./exercises.json" with { type: "json" };
import { err, localDate, fdcSearchRequest, trimFdcSearch, foodsQuery } from "./core.js";
import { activityTools } from "./activity.js";
import { coachTools } from "./coach.js";

// The plan defaults the app starts from (build/shell.html `const PLAN`, `KCAL_FLOOR`); a test keeps them equal.
export const PLAN = { kcal: 2000, kcalLo: 1850, kcalHi: 2150, proteinMin: 160, proteinMax: 170, fatLo: 55, fatHi: 70, carbsLo: 180, carbsHi: 220, goalKg: 80, start: "2026-10-25" };
export const KCAL_FLOOR = 1800;
export const FOOD_SLOTS = ["Breakfast", "Meal 1", "Snack", "Meal 2", "Extra"];
const SLOT_WORDS = { breakfast: "Breakfast", morning: "Breakfast", lunch: "Meal 1", "meal 1": "Meal 1", meal1: "Meal 1", snack: "Snack", snacks: "Snack", dinner: "Meal 2", supper: "Meal 2", "meal 2": "Meal 2", meal2: "Meal 2", extra: "Extra", other: "Extra" };
const MAX_ROWS = 80;

// ---- small helpers ------------------------------------------------------------------------------------------
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isNum = v => v !== null && v !== "" && v !== undefined && typeof v !== "boolean" && Number.isFinite(+v);
const r1 = v => Math.round(+v * 10) / 10;
const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9؀-ۿ]/g, "");
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const rid = () => Math.random().toString(36).slice(2, 9);
const longId = now => now.toString(36) + Math.random().toString(36).slice(2, 7);
const bad = (msg) => err("invalid", 400, { message: msg });
const realDate = s => DATE.test(s || "") && !isNaN(Date.parse(s + "T00:00:00Z")) && new Date(Date.parse(s + "T00:00:00Z")).toISOString().slice(0, 10) === s;
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

function pickDate(v, ctx, { future = 7 } = {}) {
  if (v === undefined || v === null || v === "" || v === "today") return ctx.today;
  if (v === "yesterday") return addDays(ctx.today, -1);
  if (!realDate(v)) throw bad("date must look like 2026-12-07");
  if (v > addDays(ctx.today, future)) throw bad("That date is too far in the future");
  if (v < "2000-01-01") throw bad("That date is too far in the past");
  return v;
}
function numIn(v, lo, hi, label, { optional } = {}) {
  if (v === undefined || v === null || v === "") { if (optional) return undefined; throw bad(label + " is required"); }
  if (!isNum(v)) throw bad(label + " must be a number");
  const n = +v; if (n < lo || n > hi) throw bad(label + " must be between " + lo + " and " + hi);
  return n;
}
// Local wall-clock time in a time zone -> epoch ms (the offset is looked up, so it also holds outside Kuwait).
export function zonedMs(date, hh, mm, tz) {
  const guess = Date.parse(date + "T" + String(hh).padStart(2, "0") + ":" + String(mm).padStart(2, "0") + ":00Z");
  let off = 0;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(guess)).map(x => [x.type, x.value]));
    off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - guess;
  } catch (e) {}
  return guess - off;
}
const localHour = (now, tz) => { try { return +new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "2-digit" }).format(new Date(now)); } catch (e) { return 12; } };
function pickSlot(v, ctx) {
  if (v === undefined || v === null || v === "") { const h = localHour(ctx.now, ctx.tz); return h < 11 ? "Breakfast" : h < 15 ? "Meal 1" : h < 18 ? "Snack" : h < 23 ? "Meal 2" : "Extra"; }
  const k = String(v).toLowerCase().trim();
  const hit = FOOD_SLOTS.find(s => s.toLowerCase() === k) || SLOT_WORDS[k];
  if (!hit) throw bad("slot must be one of " + FOOD_SLOTS.join(", "));
  return hit;
}
const sum = rows => rows.reduce((a, i) => ({ kcal: a.kcal + (+i.kcal || 0), p: a.p + (+i.p || 0), c: a.c + (+i.c || 0), f: a.f + (+i.f || 0) }), { kcal: 0, p: 0, c: 0, f: 0 });
const round4 = t => ({ kcal: Math.round(t.kcal), protein: r1(t.p), carbs: r1(t.c), fat: r1(t.f) });
const rowOut = i => ({ id: i.id, name: i.name, slot: i.slot, kcal: Math.round(+i.kcal || 0), protein: r1(+i.p || 0), carbs: r1(+i.c || 0), fat: r1(+i.f || 0), eaten: !!i.eaten });
const WHEN_WORDS = { daily: "every day", training: "training days", rest: "rest days", saturday: "Saturdays", friday: "Fridays" };
const fixedFoods = prefs => Object.values((prefs && prefs.autoFoods) || {}).filter(r => r && r.name && !r.off)
  .map(r => ({ name: r.name, when: WHEN_WORDS[r.when] || WHEN_WORDS.daily, kcal: Math.round(+r.kcal || 0), protein: r1(+r.p || 0), carbs: r1(+r.c || 0), fat: r1(+r.f || 0) }));
const dupKey = i => norm(i.name) + "|" + Math.round(+i.kcal || 0);

// Read, change, write back only if nobody else wrote in between; a few tries, then say so.
async function change(store, col, id, fn) {
  for (let i = 0; i < 4; i++) {
    const cur = await store.get(col, id);
    const next = await fn(cur ? cur.data : null);
    if (!next || next.skip) return next ? next.result : undefined;
    let ok;
    if (next.remove) ok = cur ? await store.remove(col, id, { updateTime: cur.updateTime }) : true;
    else if (next.fields && cur) ok = await store.merge(col, id, next.fields, { updateTime: cur.updateTime });
    else ok = await store.set(col, id, next.doc || next.fields, cur ? { updateTime: cur.updateTime } : { mustNotExist: true });
    if (ok) return next.result;
  }
  throw err("busy", 409, { message: "Mizan was being changed at the same moment. Try again." });
}

// ---- targets --------------------------------------------------------------------------------------------------
async function loadPrefs(store) { const d = await store.get("prefs", "main"); return (d && d.data) || {}; }
function targetsOf(prefs) {
  const profile = (prefs && prefs.profile) || {};
  const t = AppTargets.resolve(profile, PLAN);
  const floor = +profile.kcalFloor > 0 ? Math.round(+profile.kcalFloor) : KCAL_FLOOR;
  return { t, floor, profile };
}
// The day's calorie target the way the app's kcalTarget() builds it for a plain cut: the base target, lowered by
// at most 150 for an earlier surplus being spread (days/{date}.budgetAdj). Diet breaks, calorie cycling and a
// reverse diet change the day's number inside the app; they are named so the assistant can say so.
function dayKcal(t, day, prefs) {
  const base = t.kcal;
  const adj = Object.values((day && day.budgetAdj) || {}).reduce((x, v) => x + Math.min(0, +v || 0), 0);
  const notes = [];
  if (prefs && prefs.cycling && prefs.cycling.on) notes.push("Calorie cycling is on in Mizan, so lift and rest days have different targets there.");
  const brk = prefs && prefs.dietBreak; if (brk && (brk.active || brk.start)) notes.push("A diet break is set up in Mizan; on break days the app's target is maintenance.");
  const rev = prefs && prefs.reverseDiet; if (rev && (rev.active || rev.start)) notes.push("A reverse diet is set up in Mizan; the app's target may be higher.");
  if (adj < 0) notes.push("Today's target is slightly lower to spread an earlier surplus.");
  return { kcal: Math.round(Math.max(base - 150, base + adj)), notes };
}
function targetsOut(t, floor) {
  return { calories: t.kcal, protein_g: { min: t.proteinMin, max: t.proteinMax }, fat_g: { min: t.fatLo, max: t.fatHi }, carbs_g: { min: t.carbsLo, max: t.carbsHi },
    goal_weight_kg: t.goalKg, maintenance_calories: t.maintenance == null ? null : t.maintenance, lowest_calories_allowed: floor,
    rule: "Exercise calories are never added back to the target." };
}

// ---- food -----------------------------------------------------------------------------------------------------
async function getDay(store, a, ctx) {
  const date = pickDate(a.date, ctx);
  const [dayDoc, prefs, wDoc] = await Promise.all([store.get("days", date), loadPrefs(store), store.get("weights", date)]);
  const day = (dayDoc && dayDoc.data) || { date, food: [] };
  const rows = Array.isArray(day.food) ? day.food : [];
  const { t, floor } = targetsOf(prefs);
  const dk = dayKcal(t, day, prefs);
  const eaten = sum(rows.filter(i => i.eaten)), planned = sum(rows);
  return {
    date, is_today: date === ctx.today,
    eaten: round4(eaten), planned_including_not_eaten: round4(planned),
    target: { calories: dk.kcal, protein_g_min: t.proteinMin, carbs_g_max: t.carbsHi, fat_g_max: t.fatHi },
    remaining: { calories: Math.round(dk.kcal - eaten.kcal), protein_g_to_minimum: r1(Math.max(0, (t.proteinMin || 0) - eaten.p)), carbs_g: r1((t.carbsHi || 0) - eaten.c), fat_g: r1((t.fatHi || 0) - eaten.f) },
    food: rows.map(rowOut),
    // Settings > Fixed daily foods in the app: what Mizan puts on a day by itself as planned rows. Only these repeat.
    fixed_daily_foods: fixedFoods(prefs),
    // The app's own total: the manual counter plus what the smart bottle (WaterH via Fitbit / Health Connect) reported.
    water_ml: Math.round((+day.water || 0) + (day.waterh && +day.waterh.ml || 0)),
    water: { manual_ml: +day.water || 0, bottle_ml: day.waterh && +day.waterh.ml ? Math.round(+day.waterh.ml) : 0, bottle_synced_at: day.waterh && day.waterh.at || null, bottle_source: day.waterh && day.waterh.source || null },
    weight_kg: wDoc && wDoc.data ? wDoc.data.kg : null,
    notes: dk.notes, lowest_calories_allowed: floor,
  };
}

function foodNumbers(a, { partial } = {}) {
  const o = {};
  const put = (k, v, hi, label) => { const n = numIn(v, 0, hi, label, { optional: partial || k !== "kcal" }); if (n !== undefined) o[k] = k === "kcal" ? Math.round(n) : r1(n); };
  put("kcal", a.calories !== undefined ? a.calories : a.kcal, 6000, "calories");
  put("p", a.protein, 600, "protein"); put("c", a.carbs, 1000, "carbs"); put("f", a.fat, 500, "fat");
  if (!partial) { o.p = o.p || 0; o.c = o.c || 0; o.f = o.f || 0; }
  return o;
}
async function logFood(store, a, ctx) {
  const date = pickDate(a.date, ctx);
  const name = clean(a.name, 80); if (!name) throw bad("name is required");
  const row = Object.assign({ id: rid(), at: ctx.now, name, slot: pickSlot(a.slot, ctx), eaten: a.eaten === undefined ? true : !!a.eaten }, foodNumbers(a));
  if (a.estimated) row.est = true;
  // Calories that cannot belong to these macros are a typing or unit slip more often than a real food.
  const fromMacros = row.p * 4 + row.c * 4 + row.f * 9;
  const warn = fromMacros > 0 && Math.abs(fromMacros - row.kcal) > Math.max(120, row.kcal * 0.4) ? "The macros add up to about " + Math.round(fromMacros) + " kcal, not " + row.kcal + ". Check the numbers with the user." : undefined;
  return change(store, "days", date, day => {
    const d = day || { date, food: [], water: 0, supps: {}, treadmill: false };
    const food = Array.isArray(d.food) ? d.food.slice() : [];
    const dup = food.find(i => dupKey(i) === dupKey(row));
    if (dup && !a.allow_duplicate) return { skip: true, result: { logged: false, duplicate: true, existing: rowOut(dup), message: "The same food with the same calories is already logged on " + date + ". Ask the user; call again with allow_duplicate true only if they want it twice." } };
    if (food.length >= MAX_ROWS) throw bad("That day already has " + MAX_ROWS + " food rows");
    food.push(row);
    const eaten = sum(food.filter(i => i.eaten));
    const result = { logged: true, date, item: rowOut(row), day_eaten: round4(eaten), warning: warn };
    return day ? { fields: { food }, result } : { doc: Object.assign(d, { food }), result };
  });
}
async function updateFood(store, a, ctx) {
  const date = pickDate(a.date, ctx);
  const id = clean(a.id, 40); if (!id) throw bad("id is required (from get_day)");
  const patch = foodNumbers(a, { partial: true });
  if (a.name !== undefined) { patch.name = clean(a.name, 80); if (!patch.name) throw bad("name cannot be empty"); }
  if (a.slot !== undefined) patch.slot = pickSlot(a.slot, ctx);
  if (a.eaten !== undefined) patch.eaten = !!a.eaten;
  if (!Object.keys(patch).length) throw bad("Nothing to change");
  return change(store, "days", date, day => {
    const food = day && Array.isArray(day.food) ? day.food.slice() : [];
    const i = food.findIndex(x => x.id === id);
    if (i < 0) throw err("not_found", 404, { message: "No food row with that id on " + date + ". Read the day again." });
    const before = rowOut(food[i]);
    food[i] = Object.assign({}, food[i], patch);
    return { fields: { food }, result: { updated: true, date, before, after: rowOut(food[i]), day_eaten: round4(sum(food.filter(x => x.eaten))) } };
  });
}
async function removeFood(store, a, ctx) {
  const date = pickDate(a.date, ctx);
  const id = clean(a.id, 40); if (!id) throw bad("id is required (from get_day)");
  return change(store, "days", date, day => {
    const food = day && Array.isArray(day.food) ? day.food.slice() : [];
    const i = food.findIndex(x => x.id === id);
    if (i < 0) throw err("not_found", 404, { message: "No food row with that id on " + date + ". Read the day again." });
    const gone = rowOut(food[i]);
    if (a.confirm !== true) return { skip: true, result: { removed: false, needs_confirmation: true, would_remove: gone, message: "Ask the user to confirm removing this, then call again with confirm true." } };
    food.splice(i, 1);
    return { fields: { food }, result: { removed: true, date, item: gone, day_eaten: round4(sum(food.filter(x => x.eaten))) } };
  });
}
async function saveCustomFood(store, a, ctx) {
  const name = clean(a.name, 80); if (!name) throw bad("name is required");
  const per = a.per === "serving" ? "serving" : "100g";
  const n = foodNumbers(a);
  const code = "my-" + String(name).toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  if (code === "my-") throw bad("name needs letters or digits");
  const nutrients = { kcal: n.kcal, p: n.p, c: n.c, f: n.f };
  const label = clean(a.serving_label, 40) || undefined;
  let per100, serving = null;
  if (per === "100g") { per100 = nutrients; const g = numIn(a.serving_g, 1, 5000, "serving_g", { optional: true }); if (g) serving = { g, label: label || g + " g" }; }
  else {
    const g = numIn(a.serving_g, 1, 5000, "serving_g", { optional: true });
    if (g) { per100 = Object.fromEntries(Object.entries(nutrients).map(([k, v]) => [k, Math.round(v / g * 100 * 10) / 10])); serving = { g, label: label || g + " g" }; }
    else { per100 = nutrients; serving = { g: 100, label: label || "1 serving" }; } // a serving with no weight: one serving scales right (shell saveCustomFood)
  }
  const prod = { code, name, brand: clean(a.brand, 60), quantity: "", basis: "g", per100, serving, missing: [], derived: false, source: "manual", from: null, at: ctx.today };
  const cur = await store.get("barcodes", code);
  if (cur && a.confirm !== true) return { saved: false, needs_confirmation: true, existing: { name: cur.data.name, brand: cur.data.brand, per100: cur.data.per100, serving: cur.data.serving }, message: "A personal food with this name already exists. Ask the user to confirm replacing it, then call again with confirm true." };
  const ok = await store.set("barcodes", code, prod, cur ? { updateTime: cur.updateTime } : { mustNotExist: true });
  if (!ok) throw err("busy", 409, { message: "Mizan was being changed at the same moment. Try again." });
  return { saved: true, id: code, name, per100, serving, where: "It now shows in Mizan under Add food, Search, as Your entry." };
}

const scaleOf = (per100, g) => ({ calories: per100.kcal == null ? null : Math.round(per100.kcal * g / 100), protein: per100.p == null ? null : r1(per100.p * g / 100), carbs: per100.c == null ? null : r1(per100.c * g / 100), fat: per100.f == null ? null : r1(per100.f * g / 100) });
async function searchFoods(store, a, ctx) {
  const q = clean(a.query, 80); if (q.length < 2) throw bad("query needs at least 2 characters");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const match = s => { const n = String(s || "").toLowerCase(); return words.every(w => n.includes(w)); };
  const [lib, recipes, meals, days] = await Promise.all([store.list("barcodes"), store.list("recipes"), store.list("meals"), store.query("days", { field: "__name__", from: addDays(ctx.today, -45), limit: 60, desc: false })]);
  const out = { query: q, your_foods: [], recently_logged: [], saved_meals: [], usda: [] };
  lib.forEach(({ data: p, id }) => { if (!p || !match((p.name || "") + " " + (p.brand || ""))) return;
    const per100 = p.per100 || {}; const s = p.serving && +p.serving.g > 0 ? p.serving : null;
    out.your_foods.push({ id, name: p.name, brand: p.brand || undefined, per_100g: scaleOf(per100, 100), serving: s ? Object.assign({ label: s.label || s.g + " g", grams: s.g }, scaleOf(per100, s.g)) : undefined, source: p.source === "manual" ? "your entry" : "barcode" }); });
  recipes.forEach(({ data: r, id }) => { if (r && match(r.name)) out.your_foods.push({ id, name: r.name, source: "your recipe", note: "Open Mizan for the recipe's per-serving numbers." }); });
  meals.forEach(({ data: m }) => { if (m && match((m.name || "") + " " + (m.items || []).map(i => i.name).join(" "))) out.saved_meals.push({ name: m.name, items: (m.items || []).slice(0, 12).map(i => ({ name: i.name, slot: i.slot, calories: Math.round(+i.kcal || 0), protein: r1(+i.p || 0), carbs: r1(+i.c || 0), fat: r1(+i.f || 0) })) }); });
  const seen = new Set();
  days.slice().reverse().forEach(({ data: d }) => ((d && d.food) || []).forEach(i => { const k = dupKey(i); if (!match(i.name) || seen.has(k)) return; seen.add(k);
    out.recently_logged.push({ name: i.name, calories: Math.round(+i.kcal || 0), protein: r1(+i.p || 0), carbs: r1(+i.c || 0), fat: r1(+i.f || 0), last_logged: d.date }); }));
  out.your_foods = out.your_foods.slice(0, 12); out.recently_logged = out.recently_logged.slice(0, 12); out.saved_meals = out.saved_meals.slice(0, 5);
  if (a.include_usda !== false && ctx.fetch) {
    try {
      const { url, init } = fdcSearchRequest(foodsQuery(new URLSearchParams({ q, pageSize: "8" })), ctx.fdcKey);
      const res = await ctx.fetch(url, init);
      if (res.ok) out.usda = trimFdcSearch(await res.json().catch(() => null)).foods.slice(0, 8);
      else out.usda_note = res.status === 429 ? "USDA search is rate limited right now." : "USDA search is unavailable right now.";
    } catch (e) { out.usda_note = "USDA search is unavailable right now."; }
  }
  out.how_to_log = "Scale the numbers to the amount eaten, then call log_food with the final calories and macros.";
  return out;
}

// ---- weight and progress --------------------------------------------------------------------------------------
async function getWeights(store, a, ctx) {
  const to = a.to ? pickDate(a.to, ctx) : ctx.today;
  const from = a.from ? pickDate(a.from, ctx) : addDays(to, -89);
  if (from > to) throw bad("from must be before to");
  const [docs, prefs] = await Promise.all([store.query("weights", { field: "__name__", from, to, limit: 400, desc: false }), loadPrefs(store)]);
  const ws = docs.map(d => ({ date: d.data.date || d.id, kg: +d.data.kg })).filter(w => Number.isFinite(w.kg)).sort((x, y) => x.date < y.date ? -1 : 1);
  const { t, profile } = targetsOf(prefs);
  const avg = arr => arr.length ? r1(arr.reduce((s, w) => s + w.kg, 0) / arr.length) : null;
  const last7 = ws.filter(w => w.date > addDays(to, -7)), prev7 = ws.filter(w => w.date > addDays(to, -14) && w.date <= addDays(to, -7));
  const latest = ws[ws.length - 1] || null, startKg = +profile.startKg || null;
  const wk = await store.query("lb_workouts", { field: "start", from: zonedMs(addDays(to, -29), 0, 0, ctx.tz), to: zonedMs(to, 23, 59, ctx.tz), limit: 100 });
  return { from, to, weigh_ins: ws.slice(-120), latest, average_last_7_days: avg(last7), average_previous_7_days: avg(prev7),
    change_week_over_week_kg: avg(last7) != null && avg(prev7) != null ? r1(avg(last7) - avg(prev7)) : null,
    start_weight_kg: startKg, goal_weight_kg: t.goalKg, lost_since_start_kg: startKg && latest ? r1(startKg - latest.kg) : null, to_goal_kg: latest && t.goalKg ? r1(latest.kg - t.goalKg) : null,
    workouts_last_30_days: wk.filter(w => w.data && w.data.end).length };
}
async function logWeight(store, a, ctx) {
  const date = pickDate(a.date, ctx, { future: 0 });
  const kg = r1(numIn(a.kg !== undefined ? a.kg : a.weight_kg, 20, 400, "kg"));
  return change(store, "weights", date, cur => {
    if (cur && +cur.kg === kg) return { skip: true, result: { logged: false, duplicate: true, date, kg, message: "That weigh-in is already saved." } };
    if (cur && a.confirm !== true) return { skip: true, result: { logged: false, needs_confirmation: true, existing: { date, kg: cur.kg }, message: date + " already has " + cur.kg + " kg. Ask the user to confirm replacing it, then call again with confirm true." } };
    return { doc: { date, kg }, result: { logged: true, date, kg, replaced: cur ? cur.kg : undefined } };
  });
}
async function removeWeight(store, a, ctx) {
  const date = pickDate(a.date, ctx, { future: 0 });
  return change(store, "weights", date, cur => {
    if (!cur) throw err("not_found", 404, { message: "No weigh-in on " + date });
    if (a.confirm !== true) return { skip: true, result: { removed: false, needs_confirmation: true, would_remove: { date, kg: cur.kg }, message: "Ask the user to confirm, then call again with confirm true." } };
    return { remove: true, result: { removed: true, date, kg: cur.kg } };
  });
}

// ---- targets ("Your numbers") ---------------------------------------------------------------------------------
async function getTargets(store) {
  const { t, floor } = targetsOf(await loadPrefs(store));
  return targetsOut(t, floor);
}
async function updateTargets(store, a) {
  const patch = {};
  if (a.calories !== undefined) patch.cutKcal = Math.round(numIn(a.calories, 1000, 6000, "calories"));
  if (a.protein !== undefined) patch.protein = Math.round(numIn(a.protein, 40, 400, "protein"));
  if (a.fat !== undefined) patch.fat = Math.round(numIn(a.fat, 20, 250, "fat"));
  if (a.goal_weight_kg !== undefined) patch.goalKg = r1(numIn(a.goal_weight_kg, 30, 300, "goal_weight_kg"));
  if (a.maintenance_calories !== undefined) patch.maintenance = Math.round(numIn(a.maintenance_calories, 1000, 7000, "maintenance_calories"));
  if (!Object.keys(patch).length) throw bad("Nothing to change. Give calories, protein, fat, goal_weight_kg or maintenance_calories.");
  return change(store, "prefs", "main", prefs => {
    const p = prefs || {}, before = targetsOf(p);
    const profile = Object.assign({}, p.profile || {}, patch);
    const v = AppTargets.validate(profile);
    if (v.errors.length) throw bad(v.errors.map(e => e.msg).join(". "));
    if (patch.cutKcal !== undefined && patch.cutKcal < before.floor) throw err("below_floor", 400, { message: "Mizan never sets calories below " + before.floor + " kcal. Nothing was changed." });
    const after = AppTargets.resolve(profile, PLAN);
    const lowering = patch.cutKcal !== undefined && before.t.kcal != null && patch.cutKcal < before.t.kcal;
    const preview = { before: targetsOut(before.t, before.floor), after: targetsOut(after, before.floor) };
    if (a.confirm !== true) return { skip: true, result: Object.assign({ updated: false, needs_confirmation: true, message: (lowering ? "This LOWERS the calorie target. Only do it if the user asked for exactly this number. " : "") + "Show the user the before and after, then call again with confirm true." }, preview) };
    const result = Object.assign({ updated: true }, preview);
    return prefs ? { fields: { profile }, result } : { doc: { profile }, result };
  });
}

// ---- exercises, workouts, templates ----------------------------------------------------------------------------
const LIB = new Map(EXERCISES.map(([id, name, part, cat]) => [id, { id, name, part, cat }]));
const LIB_BY_NORM = new Map(EXERCISES.map(([id, name]) => [norm(name), id]));
async function exerciseBook(store) {
  const [custom, settings] = await Promise.all([store.list("lb_exercises"), store.get("lb_meta", "settings")]);
  const over = new Map(custom.map(d => [d.id, d.data || {}]));
  const all = new Map(LIB);
  over.forEach((o, id) => { if (o.custom && o.name) all.set(id, { id, name: o.name, part: o.part || "Other", cat: o.cat || "Machine", custom: true }); else if (all.has(id) && o.name) all.set(id, Object.assign({}, all.get(id), { name: o.name })); });
  const defUnit = settings && settings.data && settings.data.unit === "lb" ? "lb" : "kg";
  const byNorm = new Map(); all.forEach(e => byNorm.set(norm(e.name), e.id));
  return {
    all, defUnit,
    name: id => (all.get(id) || { name: id }).name,
    unit: id => { const o = over.get(id); return o && (o.unit === "lb" || o.unit === "kg") ? o.unit : defUnit; },
    find(text) {
      const s = clean(text, 80); if (!s) return { error: "exercise name is required" };
      if (all.has(s)) return { id: s };
      const n = norm(s); if (byNorm.has(n)) return { id: byNorm.get(n) };
      if (LIB_BY_NORM.has(n)) return { id: LIB_BY_NORM.get(n) };
      const words = s.toLowerCase().split(/[^a-z0-9؀-ۿ]+/).filter(Boolean);
      const hits = [...all.values()].filter(e => { const en = e.name.toLowerCase(); return words.every(w => en.includes(w)); });
      if (hits.length === 1) return { id: hits[0].id };
      return { candidates: hits.slice(0, 8).map(e => ({ id: e.id, name: e.name })) };
    },
  };
}
async function listExercises(store, a) {
  const book = await exerciseBook(store);
  const q = clean(a.query, 60).toLowerCase(), words = q.split(/[^a-z0-9؀-ۿ]+/).filter(Boolean);
  const part = clean(a.body_part, 20).toLowerCase();
  const hits = [...book.all.values()].filter(e => (!words.length || words.every(w => e.name.toLowerCase().includes(w))) && (!part || String(e.part).toLowerCase() === part));
  return { count: hits.length, exercises: hits.slice(0, 40).map(e => ({ id: e.id, name: e.name, body_part: e.part, equipment: e.cat, custom: e.custom || undefined })), default_unit: book.defUnit };
}

const SET_TYPES = { normal: "n", n: "n", warmup: "w", "warm-up": "w", w: "w", drop: "d", d: "d", failure: "f", f: "f" };
function readSets(list, { done, max = 20 }) {
  if (!Array.isArray(list) || !list.length) throw bad("Each exercise needs at least one set");
  if (list.length > max) throw bad("Too many sets for one exercise");
  return list.map(s => {
    const o = { t: SET_TYPES[String((s && s.type) || "normal").toLowerCase()] || "n" };
    const w = numIn(s && s.weight, 0, 1500, "weight", { optional: true }), r = numIn(s && s.reps, 0, 1000, "reps", { optional: true });
    o.w = w === undefined ? "" : Math.round(w * 100) / 100; o.r = r === undefined ? "" : Math.round(r);
    if (done) { if (o.w === "" && o.r === "") throw bad("A logged set needs reps (and a weight unless it is a bodyweight move)"); o.done = true; }
    const rpe = numIn(s && s.rpe, 1, 10, "rpe", { optional: true }); if (rpe !== undefined) o.rpe = rpe;
    return o;
  });
}
// The assistant's exercise list -> logger exercise rows. Unknown names stop the call with the nearest matches,
// unless create_custom is set, which adds a custom exercise the way the app's editor does.
async function readExercises(store, book, list, a, { done }) {
  if (!Array.isArray(list) || !list.length) throw bad("exercises is required");
  if (list.length > 30) throw bad("Too many exercises");
  const rows = [], created = [], unknown = [];
  for (const e of list) {
    const want = clean(e && (e.exercise || e.name || e.id), 80);
    const hit = book.find(want);
    let exId = hit.id;
    if (!exId) {
      if (a.create_custom === true && want) { exId = "c-" + slug(want); if (!exId || exId === "c-") throw bad("exercise name needs letters or digits"); if (!book.all.has(exId)) { created.push({ id: exId, name: want, part: "Other", cat: "Machine", custom: true }); book.all.set(exId, { id: exId, name: want, part: "Other", cat: "Machine", custom: true }); } }
      else { unknown.push({ asked: want, closest: hit.candidates || [] }); continue; }
    }
    const unit = e.unit === "lb" || e.unit === "kg" ? e.unit : book.unit(exId);
    const sets = e.sets ? readSets(e.sets, { done }) : (() => { const n = Math.round(numIn(e.set_count, 1, 20, "set_count")); const reps = numIn(e.reps, 0, 1000, "reps", { optional: true }); const w = numIn(e.weight, 0, 1500, "weight", { optional: true }); if (done && reps === undefined) throw bad("reps is required"); return Array.from({ length: n }, () => Object.assign({ t: "n", w: w === undefined ? "" : w, r: reps === undefined ? "" : Math.round(reps) }, done ? { done: true } : {})); })();
    rows.push({ exId, unit, notes: clean(e.notes, 200), sets });
  }
  if (unknown.length) throw err("unknown_exercise", 400, { message: "Some exercises are not in Mizan. Pick from the closest names (or list_exercises), or call again with create_custom true if the user wants a new custom exercise.", unknown });
  return { rows, created };
}
const setText = (s, unit) => (s.w !== "" && s.w != null ? s.w + " " + unit + " × " : "") + (s.r !== "" && s.r != null ? s.r : "?") + (s.t === "w" ? " (warm-up)" : "");
const workoutOut = (w, book, tz) => ({ id: w.id, date: w.start ? localDate(w.start, tz) : null, name: w.name, duration_min: w.start && w.end ? Math.round((w.end - w.start) / 6e4) : null, notes: w.notes || undefined,
  exercises: (w.exercises || []).map(e => ({ id: e.exId, name: book.name(e.exId), unit: e.unit, sets: (e.sets || []).filter(s => s.done !== false).map(s => setText(s, e.unit || "kg")) })) });
const templateOut = (t, book) => ({ id: t.id, name: t.name, folder: t.folder || undefined, notes: t.notes || undefined,
  exercises: (t.exercises || []).map(e => ({ id: e.exId, name: book.name(e.exId), unit: e.unit, sets: (e.sets || []).length, target: (e.sets || []).map(s => setText(s, e.unit || "kg")).join(", ") })) });

async function getWorkouts(store, a, ctx) {
  const book = await exerciseBook(store);
  const limit = Math.round(numIn(a.limit, 1, 30, "limit", { optional: true }) || 10);
  const q = { field: "start", limit: Math.min(60, limit * 2) };
  if (a.from) q.from = zonedMs(pickDate(a.from, ctx), 0, 0, ctx.tz);
  if (a.to) q.to = zonedMs(pickDate(a.to, ctx), 23, 59, ctx.tz) + 59999;
  let docs = (await store.query("lb_workouts", q)).map(d => d.data).filter(w => w && w.start && w.end);
  const ex = clean(a.exercise, 80);
  if (ex) { const hit = book.find(ex); if (!hit.id) throw err("unknown_exercise", 400, { message: "That exercise is not in Mizan.", unknown: [{ asked: ex, closest: hit.candidates || [] }] });
    docs = (await store.query("lb_workouts", Object.assign({}, q, { limit: 200 }))).map(d => d.data).filter(w => w && w.start && w.end && (w.exercises || []).some(e => e.exId === hit.id)).map(w => Object.assign({}, w, { exercises: w.exercises.filter(e => e.exId === hit.id) })); }
  return { count: Math.min(docs.length, limit), workouts: docs.slice(0, limit).map(w => workoutOut(w, book, ctx.tz)) };
}
async function logWorkout(store, a, ctx) {
  const book = await exerciseBook(store);
  const { rows, created } = await readExercises(store, book, a.exercises, a, { done: true });
  const addTo = clean(a.add_to_workout_id, 60);
  if (addTo) {
    return change(store, "lb_workouts", addTo, w => {
      if (!w) throw err("not_found", 404, { message: "No workout with that id. Use get_workouts." });
      const exercises = (w.exercises || []).map(e => Object.assign({}, e, { sets: (e.sets || []).slice() }));
      rows.forEach(r => { const cur = exercises.find(e => e.exId === r.exId && e.unit === r.unit); if (cur) cur.sets.push(...r.sets); else exercises.push(r); });
      const doc = Object.assign({}, w, { exercises, updated: ctx.now });
      return { doc, result: { logged: true, added_to: addTo, workout: workoutOut(doc, book, ctx.tz) }, created };
    }).then(async r => { for (const c of created) await store.set("lb_exercises", c.id, c); return r; });
  }
  const date = pickDate(a.date, ctx, { future: 0 });
  const dur = Math.round(numIn(a.duration_min, 1, 600, "duration_min", { optional: true }) || 60);
  let start;
  const m = /^(\d{1,2}):(\d{2})$/.exec(clean(a.start_time, 5));
  if (m && +m[1] < 24 && +m[2] < 60) start = zonedMs(date, +m[1], +m[2], ctx.tz);
  else if (date === ctx.today) start = Math.max(zonedMs(date, 0, 0, ctx.tz), ctx.now - dur * 6e4);
  else start = zonedMs(date, 18, 0, ctx.tz);
  const name = clean(a.name, 60) || "Workout";
  const same = (await store.query("lb_workouts", { field: "start", from: zonedMs(date, 0, 0, ctx.tz), to: zonedMs(date, 23, 59, ctx.tz) + 59999, limit: 10 })).map(d => d.data).filter(w => w && w.start);
  if (same.length && a.allow_duplicate !== true) return { logged: false, duplicate: true, existing: same.map(w => workoutOut(w, book, ctx.tz)), message: "There is already a workout on " + date + ". Ask the user: add these sets to it (call again with add_to_workout_id), or log a second workout (allow_duplicate true)." };
  const templates = (await store.list("lb_templates")).map(d => d.data).filter(Boolean);
  const tpl = templates.find(t => norm(t.name) === norm(name));
  const w = { id: "gpt-" + longId(ctx.now), name, start, end: start + dur * 6e4, notes: clean(a.notes, 500), exercises: rows, updated: ctx.now, source: "chatgpt" };
  if (tpl) { w.templateId = tpl.id; w.templateName = tpl.name; }
  for (const c of created) await store.set("lb_exercises", c.id, c);
  const ok = await store.set("lb_workouts", w.id, w, { mustNotExist: true });
  if (!ok) throw err("busy", 409, { message: "Try again." });
  return { logged: true, workout: workoutOut(w, book, ctx.tz), custom_exercises_created: created.length ? created.map(c => c.name) : undefined };
}
async function updateWorkout(store, a, ctx) {
  const id = clean(a.id, 60); if (!id) throw bad("id is required (from get_workouts)");
  const book = await exerciseBook(store);
  const repl = a.exercises !== undefined ? await readExercises(store, book, a.exercises, a, { done: true }) : null;
  const r = await change(store, "lb_workouts", id, w => {
    if (!w) throw err("not_found", 404, { message: "No workout with that id." });
    const doc = Object.assign({}, w, { updated: ctx.now });
    if (a.name !== undefined) { doc.name = clean(a.name, 60); if (!doc.name) throw bad("name cannot be empty"); }
    if (a.notes !== undefined) doc.notes = clean(a.notes, 500);
    if (repl) doc.exercises = repl.rows;
    if (repl && a.confirm !== true) return { skip: true, result: { updated: false, needs_confirmation: true, before: workoutOut(w, book, ctx.tz), after: workoutOut(doc, book, ctx.tz), message: "This replaces the workout's exercises and sets. Ask the user to confirm, then call again with confirm true." } };
    return { doc, result: { updated: true, workout: workoutOut(doc, book, ctx.tz) }, wrote: true };
  });
  if (repl && r && r.updated) for (const c of repl.created) await store.set("lb_exercises", c.id, c);
  return r;
}
async function removeWorkout(store, a, ctx) {
  const id = clean(a.id, 60); if (!id) throw bad("id is required (from get_workouts)");
  const book = await exerciseBook(store);
  return change(store, "lb_workouts", id, w => {
    if (!w) throw err("not_found", 404, { message: "No workout with that id." });
    if (a.confirm !== true) return { skip: true, result: { removed: false, needs_confirmation: true, would_remove: workoutOut(w, book, ctx.tz), message: "Ask the user to confirm deleting this workout, then call again with confirm true." } };
    return { remove: true, result: { removed: true, workout: workoutOut(w, book, ctx.tz) } };
  });
}
async function listTemplates(store) {
  const book = await exerciseBook(store);
  const t = (await store.list("lb_templates")).map(d => d.data).filter(x => x && x.id && x.name).sort((x, y) => String(x.folder || "").localeCompare(String(y.folder || "")) || (+x.order || 0) - (+y.order || 0));
  return { count: t.length, templates: t.map(x => templateOut(x, book)) };
}
async function saveTemplate(store, a, ctx) {
  const book = await exerciseBook(store);
  const id = clean(a.id, 60);
  const name = clean(a.name, 60);
  const repl = a.exercises !== undefined ? await readExercises(store, book, a.exercises, a, { done: false }) : null;
  if (!id) {
    if (!name) throw bad("name is required"); if (!repl) throw bad("exercises is required");
    const all = (await store.list("lb_templates")).map(d => d.data).filter(Boolean);
    const twin = all.find(t => norm(t.name) === norm(name));
    if (twin) return { saved: false, duplicate: true, existing: templateOut(twin, book), message: "A template with this name exists. To change it, call again with its id." };
    const doc = { id: longId(ctx.now), name, folder: clean(a.folder, 40) || "My templates", order: 99, notes: clean(a.notes, 500), exercises: repl.rows };
    for (const c of repl.created) await store.set("lb_exercises", c.id, c);
    if (!await store.set("lb_templates", doc.id, doc, { mustNotExist: true })) throw err("busy", 409, { message: "Try again." });
    return { saved: true, created: true, template: templateOut(doc, book) };
  }
  const r = await change(store, "lb_templates", id, t => {
    if (!t) throw err("not_found", 404, { message: "No template with that id. Use list_templates." });
    const doc = Object.assign({}, t);
    if (name) doc.name = name;
    if (a.notes !== undefined) doc.notes = clean(a.notes, 500);
    if (a.folder !== undefined && clean(a.folder, 40)) doc.folder = clean(a.folder, 40);
    if (repl) doc.exercises = repl.rows;
    if (a.confirm !== true) return { skip: true, result: { saved: false, needs_confirmation: true, before: templateOut(t, book), after: templateOut(doc, book), message: "This changes an existing template. Ask the user to confirm, then call again with confirm true." } };
    return { doc, result: { saved: true, template: templateOut(doc, book) } };
  });
  if (repl && r && r.saved) for (const c of repl.created) await store.set("lb_exercises", c.id, c);
  return r;
}
async function removeTemplate(store, a) {
  const id = clean(a.id, 60); if (!id) throw bad("id is required (from list_templates)");
  const book = await exerciseBook(store);
  return change(store, "lb_templates", id, t => {
    if (!t) throw err("not_found", 404, { message: "No template with that id." });
    if (a.confirm !== true) return { skip: true, result: { removed: false, needs_confirmation: true, would_remove: templateOut(t, book), message: "Ask the user to confirm deleting this template, then call again with confirm true." } };
    return { remove: true, result: { removed: true, template: templateOut(t, book) } };
  });
}

// ---- the tool list (what the plugin shows ChatGPT) --------------------------------------------------------------
const S = (properties, required) => ({ type: "object", properties, required: required || [], additionalProperties: false });
const str = d => ({ type: "string", description: d }), numb = d => ({ type: "number", description: d }), bool = d => ({ type: "boolean", description: d });
const DATE_D = "Day as YYYY-MM-DD in the user's own time zone. Leave out for today.";
const CONFIRM_D = "Set true only after the user has clearly said yes to the preview from the first call.";
const SET = { type: "object", properties: { weight: numb("Weight in the exercise's unit. Leave out for bodyweight."), reps: numb("Repetitions"), type: { type: "string", enum: ["normal", "warmup", "drop", "failure"] }, rpe: numb("Optional effort 1-10") }, additionalProperties: false };
const EX_ITEM = (forTpl) => ({ type: "object", properties: Object.assign({ exercise: str("Exercise name or id as Mizan knows it (see list_exercises)"), unit: { type: "string", enum: ["kg", "lb"], description: "Leave out to use the exercise's usual unit" }, notes: str("Optional note"), sets: { type: "array", items: SET, description: forTpl ? "Target sets" : "The sets done, in order" } }, forTpl ? { set_count: numb("Instead of sets: how many sets"), reps: numb("with set_count: target reps"), weight: numb("with set_count: target weight") } : {}), required: ["exercise"], additionalProperties: false });
const T = (name, title, description, inputSchema, run, kind) => ({ name, title, description, inputSchema, run, readOnly: kind === "read", destructive: kind === "delete" });
export const TOOLS = [
  T("get_day", "Read a day", "Calories and macros eaten on a day, the day's targets, what is left, the food rows with their ids, water drunk (smart bottle plus manual) and that day's weigh-in. Read this before logging so numbers and duplicates are right.", S({ date: str(DATE_D) }), getDay, "read"),
  T("search_foods", "Search foods", "Search the user's own foods (personal entries, barcode library, recipes, saved meals), foods they logged recently, and USDA. Returns numbers per 100 g or per serving to scale.", S({ query: str("Food name"), include_usda: bool("false to search only the user's own foods") }, ["query"]), searchFoods, "read"),
  T("log_food", "Log food", "Add one food to a day with its final calories and macros (already scaled to the amount eaten). Holds back an exact repeat unless allow_duplicate is true. Never invent numbers: use search_foods, a label the user gave, or ask.", S({ name: str("Food name with the amount, e.g. 'Chicken breast, grilled, 200 g'"), calories: numb("kcal for the amount eaten"), protein: numb("g"), carbs: numb("g"), fat: numb("g"), slot: { type: "string", enum: FOOD_SLOTS, description: "Leave out to pick by time of day" }, date: str(DATE_D), eaten: bool("false to plan it without marking it eaten. Default true."), estimated: bool("true when the numbers are an estimate"), allow_duplicate: bool("true only after the user said they want the same food logged twice") }, ["name", "calories"]), logFood, "write"),
  T("update_food", "Edit a food row", "Change a logged food row (name, numbers, slot or eaten). Needs the row id from get_day.", S({ id: str("Row id from get_day"), date: str(DATE_D), name: str("New name"), calories: numb("kcal"), protein: numb("g"), carbs: numb("g"), fat: numb("g"), slot: { type: "string", enum: FOOD_SLOTS }, eaten: bool("Eaten or only planned") }, ["id"]), updateFood, "write"),
  T("remove_food", "Remove a food row", "Delete a logged food row. The first call returns a preview; call again with confirm true after the user agrees.", S({ id: str("Row id from get_day"), date: str(DATE_D), confirm: bool(CONFIRM_D) }, ["id"]), removeFood, "delete"),
  T("save_custom_food", "Save a personal food", "Save a food from its nutrition label so the user can find it in Mizan's search later. Give the label's numbers per 100 g, or per serving with the serving weight.", S({ name: str("Product name"), brand: str("Brand"), per: { type: "string", enum: ["100g", "serving"], description: "What the numbers are for" }, serving_g: numb("Serving weight in grams, if known"), serving_label: str("e.g. '1 bar'"), calories: numb("kcal"), protein: numb("g"), carbs: numb("g"), fat: numb("g"), confirm: bool("true to replace a personal food of the same name, after the user agrees") }, ["name", "per", "calories"]), saveCustomFood, "write"),
  T("get_weights", "Weight and progress", "Weigh-ins in a date range (default the last 90 days) with 7-day averages, change, start and goal weight, and how many workouts were done in the last 30 days.", S({ from: str("YYYY-MM-DD"), to: str("YYYY-MM-DD") }), getWeights, "read"),
  T("log_weight", "Log a weigh-in", "Save the body weight in kg for a day. Replacing a different weight on the same day needs confirm true.", S({ kg: numb("Body weight in kilograms"), date: str(DATE_D), confirm: bool(CONFIRM_D) }, ["kg"]), logWeight, "write"),
  T("remove_weight", "Remove a weigh-in", "Delete a day's weigh-in. The first call returns a preview; call again with confirm true after the user agrees.", S({ date: str(DATE_D), confirm: bool(CONFIRM_D) }, ["date"]), removeWeight, "delete"),
  T("get_targets", "Read nutrition targets", "The user's calorie, protein, fat and carb targets, goal weight and the lowest calories Mizan allows.", S({}), getTargets, "read"),
  T("update_targets", "Change nutrition targets", "Change the calorie target, protein, fat, goal weight or maintenance calories. Only when the user asks for a specific change; never lower calories on your own. The first call returns before and after; call again with confirm true after the user agrees. Calories under Mizan's floor are refused.", S({ calories: numb("Daily calorie target"), protein: numb("Daily protein minimum, g"), fat: numb("Daily fat, g"), goal_weight_kg: numb("Goal weight"), maintenance_calories: numb("Maintenance calories"), confirm: bool(CONFIRM_D) }), updateTargets, "write"),
  T("list_exercises", "Find exercises", "Find exercises in Mizan's library and the user's custom exercises by name or body part, with the ids to use when logging.", S({ query: str("Part of the name, e.g. 'bench press'"), body_part: str("Chest, Back, Shoulders, Biceps, Triceps, Forearms, Quads, Hamstrings, Glutes, Adductors, Calves, Core, Cardio or Other") }), listExercises, "read"),
  T("get_workouts", "Workout history", "Finished workouts, newest first, with every exercise and set. Filter by dates or by one exercise.", S({ from: str("YYYY-MM-DD"), to: str("YYYY-MM-DD"), exercise: str("Only workouts with this exercise"), limit: numb("How many, 1-30. Default 10.") }), getWorkouts, "read"),
  T("log_workout", "Log a workout", "Save a finished workout with its exercises, weights, reps and sets, or add sets to an existing workout with add_to_workout_id. If the day already has a workout the call is held back so the user can choose. Exercise names must match Mizan's.", S({ exercises: { type: "array", items: EX_ITEM(false) }, name: str("Workout name, e.g. 'Push A'. Use a template's name when it follows one."), date: str(DATE_D), start_time: str("HH:MM, 24-hour, optional"), duration_min: numb("Length in minutes, optional"), notes: str("Optional"), add_to_workout_id: str("Add these sets to this workout instead of creating one"), allow_duplicate: bool("true only after the user asked for a second workout on that day"), create_custom: bool("true only after the user asked to add an exercise Mizan does not have") }, ["exercises"]), logWorkout, "write"),
  T("update_workout", "Edit a workout", "Rename a workout, change its notes, or replace all its exercises and sets. Replacing sets returns a preview first and needs confirm true.", S({ id: str("Workout id from get_workouts"), name: str("New name"), notes: str("New notes"), exercises: { type: "array", items: EX_ITEM(false), description: "The full new list; replaces what is there" }, confirm: bool(CONFIRM_D), create_custom: bool("see log_workout") }, ["id"]), updateWorkout, "write"),
  T("remove_workout", "Delete a workout", "Delete a workout from history. The first call returns a preview; call again with confirm true after the user agrees.", S({ id: str("Workout id from get_workouts"), confirm: bool(CONFIRM_D) }, ["id"]), removeWorkout, "delete"),
  T("list_templates", "Workout templates", "The user's workout templates with their exercises and target sets.", S({}), listTemplates, "read"),
  T("save_template", "Create or change a template", "Create a workout template (no id), or change one (with its id). Changing an existing template returns a preview first and needs confirm true.", S({ id: str("Template id from list_templates; leave out to create"), name: str("Template name"), folder: str("Folder, default 'My templates'"), notes: str("Optional"), exercises: { type: "array", items: EX_ITEM(true) }, confirm: bool(CONFIRM_D), create_custom: bool("see log_workout") }), saveTemplate, "write"),
  T("remove_template", "Delete a template", "Delete a workout template. The first call returns a preview; call again with confirm true after the user agrees.", S({ id: str("Template id from list_templates"), confirm: bool(CONFIRM_D) }, ["id"]), removeTemplate, "delete"),
];
// Activity and energy tools (worker/src/activity.js), all read-only. ACTIVITY_TOOLS = "off" in wrangler.toml takes
// them out of the list and refuses calls: the rollback switch.
export const ACTIVITY_TOOLS = activityTools({ pickDate, zonedMs, loadPrefs, targetsOf, bad, PLAN }).map(t => T(t.name, t.title, t.description, t.inputSchema, t.run, "read"));
const ACTIVITY_NAMES = new Set(ACTIVITY_TOOLS.map(t => t.name));
TOOLS.push(...ACTIVITY_TOOLS);
// Coaching tools (worker/src/coach.js): nutrition averages, cardio, strength, recipes, restaurant meals, supplements,
// measurements, weekly review, meal suggestions. COACH_TOOLS = "off" in wrangler.toml takes them out the same way.
export const COACH_TOOLS = coachTools({ pickDate, zonedMs, loadPrefs, targetsOf, bad, PLAN, change, clean, numIn, exerciseBook, run: name => BY_NAME.get(name).run }).map(t => T(t.name, t.title, t.description, t.inputSchema, t.run, t.kind));
const COACH_NAMES = new Set(COACH_TOOLS.map(t => t.name));
TOOLS.push(...COACH_TOOLS);
const BY_NAME = new Map(TOOLS.map(t => [t.name, t]));
const isOff = v => String(v || "").toLowerCase() === "off";
const activityOff = o => !!o && isOff(o.activity);
const hidden = (o, name) => !!o && ((isOff(o.activity) && ACTIVITY_NAMES.has(name)) || (isOff(o.coach) && COACH_NAMES.has(name)));
export const toolList = (o) => TOOLS.filter(t => !hidden(o, t.name)).map(({ name, title, description, inputSchema, readOnly, destructive }) => ({ name, title, description, inputSchema, readOnly, destructive }));

// Run one tool. ctx = {now, tz, fetch, fdcKey}. Unknown argument names are dropped, never passed on.
export async function runTool(store, name, args, ctx) {
  const tool = BY_NAME.get(name);
  if (!tool) throw err("unknown_tool", 404);
  if (COACH_NAMES.has(name) && isOff(ctx && ctx.coach)) throw err("tool_disabled", 403, { message: "These tools are switched off on the Mizan service for now." });
  if (ACTIVITY_NAMES.has(name) && activityOff(ctx)) throw err("tool_disabled", 403, { message: "Activity tools are switched off on the Mizan service for now." });
  const a = {}; const props = tool.inputSchema.properties || {};
  if (args && typeof args === "object" && !Array.isArray(args)) for (const k of Object.keys(props)) if (args[k] !== undefined && args[k] !== null) a[k] = args[k];
  const c = Object.assign({ now: Date.now(), tz: "Asia/Kuwait" }, ctx); c.today = localDate(c.now, c.tz);
  return tool.run(store, a, c);
}
