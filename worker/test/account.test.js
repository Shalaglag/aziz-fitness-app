// Account tools (worker/src/account.js), the link (link.js) and the Firestore client (firestore.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { TOOLS, toolList, runTool, PLAN, KCAL_FLOOR, FOOD_SLOTS, zonedMs } from "../src/account.js";
import { newCode, newToken, normCode, sha256, linkStart, linkClaim, linkUse, linkStatus, LINK } from "../src/link.js";
import { encodeFields, decodeFields, userStore, exchangeRefreshToken } from "../src/firestore.js";
const require = createRequire(import.meta.url);

// An in-memory store with the same contract as userStore (updateTime preconditions included).
function fakeStore(seed) {
  const cols = JSON.parse(JSON.stringify(seed || {})); let tick = 0; const times = {};
  const k = (c, id) => c + "/" + id;
  const doc = (c, id) => cols[c] && cols[c][id] !== undefined ? { data: JSON.parse(JSON.stringify(cols[c][id])), updateTime: times[k(c, id)] || "t0", id } : null;
  const cond = (c, id, o) => !(o && o.updateTime && (times[k(c, id)] || "t0") !== o.updateTime) && !(o && o.mustNotExist && cols[c] && cols[c][id] !== undefined);
  return {
    cols, writes: 0,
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
    async remove(c, id, o) { if (!cond(c, id, o)) return false; if (cols[c]) delete cols[c][id]; this.writes++; return true; },
  };
}
const NOW = Date.parse("2026-12-07T16:30:00Z"); // 19:30 in Kuwait
const ctx = { now: NOW, tz: "Asia/Kuwait" };
const run = (s, name, args) => runTool(s, name, args, ctx);
const code = async (p) => { try { await p; return null; } catch (e) { return e; } };

test("plan defaults and floor match the app shell; exercise list matches the logger library", () => {
  const shell = fs.readFileSync(new URL("../../build/shell.html", import.meta.url), "utf8");
  const m = /const PLAN = (\{[^}]+\});/.exec(shell); assert.ok(m);
  assert.deepEqual(PLAN, Function("return " + m[1])());
  assert.equal(KCAL_FLOOR, +/let KCAL_FLOOR = (\d+);/.exec(shell)[1]);
  assert.deepEqual(FOOD_SLOTS, Function("return " + /const FOOD_SLOTS=(\[[^\]]+\]);/.exec(shell)[1])());
  require("../../modules/workout-logger/workout-logger.js");
  const lib = Object.values(globalThis.WorkoutLogger.library).map(e => [e.id, e.name, e.part, e.cat]);
  assert.deepEqual(JSON.parse(fs.readFileSync(new URL("../src/exercises.json", import.meta.url), "utf8")), lib, "regenerate worker/src/exercises.json (see worker/README.md)");
});

test("tool list: every tool has a schema; reads are marked read-only, deletes destructive", () => {
  const l = toolList(); assert.equal(l.length, TOOLS.length); assert.ok(l.length >= 19);
  l.forEach(t => { assert.match(t.name, /^[a-z_]+$/); assert.equal(t.inputSchema.type, "object"); assert.equal(t.inputSchema.additionalProperties, false); assert.ok(t.description.length > 20); });
  assert.deepEqual(l.filter(t => t.destructive).map(t => t.name).sort(), ["remove_food", "remove_recipe", "remove_template", "remove_weight", "remove_workout"]);
  assert.ok(l.filter(t => t.readOnly).every(t => /^(get_|list_|search_)/.test(t.name)));
  assert.ok(l.filter(t => !t.readOnly).every(t => !/^(get_|list_|search_)/.test(t.name)));
});

test("log_food writes the app's row shape, updates the day and reports what is left", async () => {
  const s = fakeStore({ days: { "2026-12-07": { date: "2026-12-07", food: [{ id: "a1", name: "Adonis bar", slot: "Snack", kcal: 190, p: 20, c: 5, f: 9, eaten: true }], water: 500, supps: { creatine: true } } } });
  const r = await run(s, "log_food", { name: "Chicken breast 200 g", calories: 330, protein: 62, carbs: 0, fat: 7.2, extra: "ignored" });
  assert.equal(r.logged, true); assert.equal(r.item.slot, "Meal 2"); assert.equal(r.day_eaten.kcal, 520);
  const day = s.cols.days["2026-12-07"];
  assert.equal(day.water, 500); assert.deepEqual(day.supps, { creatine: true }); // other fields untouched
  const row = day.food[1];
  assert.deepEqual(Object.keys(row).sort(), ["at", "c", "eaten", "f", "id", "kcal", "name", "p", "slot"]);
  assert.equal(row.at, NOW); assert.equal(row.eaten, true); assert.match(row.id, /^[a-z0-9]{5,9}$/);
  const d = await run(s, "get_day", {});
  assert.equal(d.eaten.kcal, 520); assert.equal(d.target.calories, 2000); assert.equal(d.remaining.calories, 1480); assert.equal(d.remaining.protein_g_to_minimum, 78); assert.equal(d.food.length, 2);
});

test("log_food on a new day creates the day; a repeat is held back until allowed; bad input is refused", async () => {
  const s = fakeStore({});
  await run(s, "log_food", { name: "Oats", calories: 300, protein: 10, carbs: 54, fat: 5, date: "2026-12-06", slot: "breakfast" });
  assert.equal(s.cols.days["2026-12-06"].date, "2026-12-06"); assert.equal(s.cols.days["2026-12-06"].food[0].slot, "Breakfast");
  const again = await run(s, "log_food", { name: "oats ", calories: 300, date: "2026-12-06" });
  assert.equal(again.logged, false); assert.equal(again.duplicate, true); assert.equal(s.cols.days["2026-12-06"].food.length, 1);
  assert.equal((await run(s, "log_food", { name: "Oats", calories: 300, date: "2026-12-06", allow_duplicate: true })).logged, true);
  for (const a of [{ name: "", calories: 100 }, { name: "x", calories: -5 }, { name: "x", calories: 99999 }, { name: "x", calories: "abc" }, { name: "x", calories: 100, date: "2027-12-01" }, { name: "x", calories: 100, date: "12/07" }, { name: "x", calories: 100, slot: "brunch" }])
    assert.equal((await code(run(s, "log_food", a))).code, "invalid", JSON.stringify(a));
  const w = await run(s, "log_food", { name: "Rice", calories: 900, protein: 4, carbs: 45, fat: 0 });
  assert.match(w.warning, /macros add up/);
});

test("update_food and remove_food: by id, with a confirmation step before deleting", async () => {
  const s = fakeStore({ days: { "2026-12-07": { date: "2026-12-07", food: [{ id: "a1", name: "Bar", slot: "Snack", kcal: 190, p: 20, c: 5, f: 9, eaten: false }, { id: "a2", name: "Rice", slot: "Meal 1", kcal: 260, p: 5, c: 57, f: 0.5, eaten: true }] } } });
  const u = await run(s, "update_food", { id: "a1", eaten: true, calories: 200 });
  assert.equal(u.after.kcal, 200); assert.equal(u.after.eaten, true); assert.equal(s.cols.days["2026-12-07"].food[0].p, 20);
  assert.equal((await code(run(s, "update_food", { id: "zz", eaten: true }))).code, "not_found");
  const p = await run(s, "remove_food", { id: "a2" });
  assert.equal(p.removed, false); assert.equal(p.needs_confirmation, true); assert.equal(s.cols.days["2026-12-07"].food.length, 2);
  assert.equal((await run(s, "remove_food", { id: "a2", confirm: "yes" })).removed, false, "only a real true confirms");
  const r = await run(s, "remove_food", { id: "a2", confirm: true });
  assert.equal(r.removed, true); assert.deepEqual(s.cols.days["2026-12-07"].food.map(i => i.id), ["a1"]);
});

test("a write that loses a race is retried on fresh data, never overwriting the other change", async () => {
  const s = fakeStore({ days: { "2026-12-07": { date: "2026-12-07", food: [] } } });
  const merge = s.merge.bind(s); let first = true;
  s.merge = async (c, id, f, o) => { if (first) { first = false; s.cols.days[id].food.push({ id: "phone", name: "From phone", kcal: 100, eaten: true }); await s.set(c, id, s.cols.days[id]); } return merge(c, id, f, o); };
  await run(s, "log_food", { name: "From ChatGPT", calories: 50 });
  assert.deepEqual(s.cols.days["2026-12-07"].food.map(i => i.name), ["From phone", "From ChatGPT"]);
});

test("save_custom_food writes a personal product the app's search reads; search_foods finds own foods first", async () => {
  const s = fakeStore({ days: { "2026-12-05": { date: "2026-12-05", food: [{ id: "x", name: "Protein pasta 80 g", kcal: 280, p: 24, c: 30, f: 4, eaten: true }] } }, meals: { m1: { id: "m1", name: "Pasta night", items: [{ name: "Protein pasta", slot: "Meal 2", kcal: 280, p: 24, c: 30, f: 4 }] } } });
  const r = await run(s, "save_custom_food", { name: "Legendary Protein Pasta", brand: "Legendary", per: "serving", serving_g: 56, calories: 200, protein: 20, carbs: 22, fat: 3 });
  assert.equal(r.id, "my-legendary-protein-pasta");
  const p = s.cols.barcodes[r.id];
  assert.equal(p.source, "manual"); assert.equal(p.per100.kcal, 357.1); assert.deepEqual(p.serving, { g: 56, label: "56 g" }); assert.equal(p.at, "2026-12-07");
  const FoodLib = require("../../modules/food-library/food-library.js");
  const rec = (FoodLib.fromLibrary || globalThis.FoodLib.fromLibrary)(r.id, p);
  assert.ok(rec && rec.name === "Legendary Protein Pasta", "the app's food library accepts the record");
  assert.equal((await run(s, "save_custom_food", { name: "Legendary Protein Pasta", per: "100g", calories: 350 })).needs_confirmation, true);
  let asked = null;
  const f = await runTool(s, "search_foods", { query: "protein pasta" }, Object.assign({}, ctx, { fetch: async (u) => { asked = String(u); return new Response(JSON.stringify({ foods: [], totalHits: 0 }), { status: 200 }); } }));
  assert.equal(f.your_foods[0].name, "Legendary Protein Pasta"); assert.equal(f.your_foods[0].serving.calories, 200);
  assert.equal(f.recently_logged[0].name, "Protein pasta 80 g"); assert.equal(f.saved_meals[0].name, "Pasta night"); assert.match(asked, /api\.nal\.usda\.gov/);
});

test("weights: log, duplicate, replace only with confirm, remove only with confirm, progress summary", async () => {
  const s = fakeStore({ prefs: { main: { profile: { startKg: 91.9, goalKg: 80 } } }, weights: { "2026-12-01": { date: "2026-12-01", kg: 86.4 }, "2026-11-25": { date: "2026-11-25", kg: 87 } } });
  assert.equal((await run(s, "log_weight", { kg: 85.96 })).kg, 86); assert.deepEqual(s.cols.weights["2026-12-07"], { date: "2026-12-07", kg: 86 });
  assert.equal((await run(s, "log_weight", { kg: 86 })).duplicate, true);
  assert.equal((await run(s, "log_weight", { kg: 85.5 })).needs_confirmation, true); assert.equal(s.cols.weights["2026-12-07"].kg, 86);
  assert.equal((await run(s, "log_weight", { kg: 85.5, confirm: true })).replaced, 86);
  assert.equal((await code(run(s, "log_weight", { kg: 5 }))).code, "invalid");
  assert.equal((await code(run(s, "log_weight", { kg: 85, date: "2026-12-08" }))).code, "invalid", "no future weigh-ins");
  const g = await run(s, "get_weights", {});
  assert.equal(g.weigh_ins.length, 3); assert.equal(g.latest.kg, 85.5); assert.equal(g.lost_since_start_kg, 6.4); assert.equal(g.to_goal_kg, 5.5); assert.equal(g.average_last_7_days, 86);
  assert.equal((await run(s, "remove_weight", { date: "2026-12-01" })).needs_confirmation, true); assert.ok(s.cols.weights["2026-12-01"]);
  assert.equal((await run(s, "remove_weight", { date: "2026-12-01", confirm: true })).removed, true); assert.equal(s.cols.weights["2026-12-01"], undefined);
});

test("targets: read from the app's rules; changes need confirmation; the calorie floor holds", async () => {
  const s = fakeStore({ prefs: { main: { dislikes: ["okra"], profile: { startKg: 91.9 } } } });
  const t = await run(s, "get_targets", {});
  assert.equal(t.calories, 2000); assert.deepEqual(t.protein_g, { min: 160, max: 170 }); assert.equal(t.lowest_calories_allowed, 1800); assert.match(t.rule, /never added back/);
  const p = await run(s, "update_targets", { protein: 180 });
  assert.equal(p.updated, false); assert.equal(p.after.protein_g.min, 180); assert.equal(s.cols.prefs.main.profile.protein, undefined);
  const low = await run(s, "update_targets", { calories: 1900 }); assert.match(low.message, /LOWERS/);
  assert.equal((await code(run(s, "update_targets", { calories: 1700, confirm: true }))).code, "below_floor");
  assert.equal((await code(run(s, "update_targets", { calories: 1500 }))).code, "below_floor");
  assert.equal((await code(run(s, "update_targets", {}))).code, "invalid");
  const d = await run(s, "update_targets", { protein: 180, calories: 2100, confirm: true });
  assert.equal(d.updated, true); assert.deepEqual(s.cols.prefs.main.profile, { startKg: 91.9, protein: 180, cutKcal: 2100 }); assert.deepEqual(s.cols.prefs.main.dislikes, ["okra"]);
  assert.equal((await run(s, "get_day", {})).target.calories, 2100);
  const s2 = fakeStore({ prefs: { main: { profile: { kcalFloor: 2000 } } } });
  assert.equal((await code(run(s2, "update_targets", { calories: 1900, confirm: true }))).code, "below_floor", "the questionnaire's own floor wins");
});

test("get_day lowers the target by at most 150 for a spread surplus and never adds exercise calories", async () => {
  const s = fakeStore({ days: { "2026-12-07": { date: "2026-12-07", food: [], budgetAdj: { a: -100, b: -200 }, treadmill: true } }, cardio: { "2026-12-07": { kcal: 400 } } });
  const d = await run(s, "get_day", {}); assert.equal(d.target.calories, 1850); assert.equal(d.remaining.calories, 1850);
});

const LB = () => ({ lb_exercises: { "c-sled-push": { id: "c-sled-push", name: "Sled Push", part: "Quads", cat: "Machine", custom: true }, "incline-bench-press-dumbbell": { id: "incline-bench-press-dumbbell", unit: "lb" } }, lb_meta: { settings: { id: "settings", unit: "kg" } },
  lb_templates: { t1: { id: "t1", name: "Push A", folder: "My templates", order: 1, notes: "", exercises: [{ exId: "bench-press-barbell", unit: "kg", notes: "", sets: [{ t: "n", w: 90, r: 8 }, { t: "n", w: 90, r: 8 }] }] } },
  lb_workouts: { w0: { id: "w0", name: "Push A", start: zonedMs("2026-12-05", 18, 0, "Asia/Kuwait"), end: zonedMs("2026-12-05", 19, 0, "Asia/Kuwait"), notes: "", exercises: [{ exId: "bench-press-barbell", unit: "kg", notes: "", sets: [{ t: "n", w: 90, r: 8, done: true }] }] } } });

test("log_workout writes the logger's workout shape, resolves names and units, and guards the day", async () => {
  const s = fakeStore(LB());
  const r = await run(s, "log_workout", { name: "Push A", exercises: [{ exercise: "Bench Press (Barbell)", sets: [{ weight: 90, reps: 8 }, { weight: 90, reps: 7 }, { weight: 40, reps: 10, type: "warmup" }] }, { exercise: "incline bench press dumbbell", sets: [{ weight: 65, reps: 10 }] }, { exercise: "sled push", sets: [{ weight: 100, reps: 5 }] }] });
  assert.equal(r.logged, true);
  const w = Object.values(s.cols.lb_workouts).find(x => x.id !== "w0");
  assert.match(w.id, /^gpt-/); assert.equal(w.templateId, "t1"); assert.equal(w.end - w.start, 3600e3); assert.ok(w.end <= NOW + 1); assert.equal(w.updated, NOW);
  assert.deepEqual(w.exercises.map(e => [e.exId, e.unit]), [["bench-press-barbell", "kg"], ["incline-bench-press-dumbbell", "lb"], ["c-sled-push", "kg"]]);
  assert.deepEqual(w.exercises[0].sets, [{ t: "n", w: 90, r: 8, done: true }, { t: "n", w: 90, r: 7, done: true }, { t: "w", w: 40, r: 10, done: true }]);
  const dup = await run(s, "log_workout", { exercises: [{ exercise: "bench-press-barbell", sets: [{ weight: 60, reps: 5 }] }] });
  assert.equal(dup.logged, false); assert.equal(dup.duplicate, true); assert.equal(Object.keys(s.cols.lb_workouts).length, 2);
  const add = await run(s, "log_workout", { add_to_workout_id: w.id, exercises: [{ exercise: "bench-press-barbell", sets: [{ weight: 60, reps: 5 }] }, { exercise: "Squat (Barbell)", sets: [{ weight: 100, reps: 5 }] }] });
  assert.equal(add.added_to, w.id); assert.equal(s.cols.lb_workouts[w.id].exercises[0].sets.length, 4); assert.equal(s.cols.lb_workouts[w.id].exercises.length, 4);
  const unk = await code(run(s, "log_workout", { date: "2026-12-01", exercises: [{ exercise: "bench", sets: [{ weight: 60, reps: 5 }] }] }));
  assert.equal(unk.code, "unknown_exercise"); assert.ok(unk.unknown[0].closest.length > 1);
  const made = await run(s, "log_workout", { date: "2026-12-01", start_time: "07:15", duration_min: 45, create_custom: true, exercises: [{ exercise: "Zercher Carry", sets: [{ weight: 60, reps: 5 }] }] });
  assert.deepEqual(made.custom_exercises_created, ["Zercher Carry"]); assert.deepEqual(s.cols.lb_exercises["c-zercher-carry"], { id: "c-zercher-carry", name: "Zercher Carry", part: "Other", cat: "Machine", custom: true });
  assert.equal(made.workout.date, "2026-12-01"); assert.equal(made.workout.duration_min, 45);
  assert.equal((await code(run(s, "log_workout", { exercises: [{ exercise: "bench-press-barbell", sets: [{}] }], allow_duplicate: true }))).code, "invalid");
});

test("get_workouts, update_workout and remove_workout", async () => {
  const s = fakeStore(LB());
  const g = await run(s, "get_workouts", {});
  assert.equal(g.count, 1); assert.deepEqual(g.workouts[0].exercises[0], { id: "bench-press-barbell", name: "Bench Press (Barbell)", unit: "kg", sets: ["90 kg × 8"] }); assert.equal(g.workouts[0].date, "2026-12-05");
  assert.equal((await run(s, "get_workouts", { exercise: "squat barbell" })).count, 0);
  assert.equal((await run(s, "update_workout", { id: "w0", notes: "Felt strong" })).updated, true); assert.equal(s.cols.lb_workouts.w0.notes, "Felt strong");
  const p = await run(s, "update_workout", { id: "w0", exercises: [{ exercise: "bench-press-barbell", sets: [{ weight: 92.5, reps: 6 }] }] });
  assert.equal(p.needs_confirmation, true); assert.equal(s.cols.lb_workouts.w0.exercises[0].sets[0].w, 90);
  await run(s, "update_workout", { id: "w0", confirm: true, exercises: [{ exercise: "bench-press-barbell", sets: [{ weight: 92.5, reps: 6 }] }] });
  assert.equal(s.cols.lb_workouts.w0.exercises[0].sets[0].w, 92.5);
  assert.equal((await run(s, "remove_workout", { id: "w0" })).removed, false); assert.ok(s.cols.lb_workouts.w0);
  assert.equal((await run(s, "remove_workout", { id: "w0", confirm: true })).removed, true); assert.equal(s.cols.lb_workouts.w0, undefined);
  assert.equal((await code(run(s, "remove_workout", { id: "w0", confirm: true }))).code, "not_found");
});

test("templates: list, create (no doubles), change and delete only with confirmation", async () => {
  const s = fakeStore(LB());
  assert.equal((await run(s, "list_templates", {})).templates[0].exercises[0].target, "90 kg × 8, 90 kg × 8");
  assert.equal((await run(s, "save_template", { name: "push a", exercises: [{ exercise: "bench-press-barbell", set_count: 3, reps: 8 }] })).duplicate, true);
  const c = await run(s, "save_template", { name: "Pull C", exercises: [{ exercise: "Lat Pulldown (Machine)", set_count: 3, reps: 10, weight: 60 }, { exercise: "sled push", sets: [{ reps: 5 }] }] });
  assert.equal(c.created, true);
  const t = s.cols.lb_templates[c.template.id];
  assert.deepEqual(Object.keys(t).sort(), ["exercises", "folder", "id", "name", "notes", "order"]); assert.equal(t.folder, "My templates"); assert.equal(t.order, 99);
  assert.deepEqual(t.exercises[0].sets, [{ t: "n", w: 60, r: 10 }, { t: "n", w: 60, r: 10 }, { t: "n", w: 60, r: 10 }]); assert.deepEqual(t.exercises[1].sets, [{ t: "n", w: "", r: 5 }]);
  assert.equal((await run(s, "save_template", { id: "t1", name: "Push A+" })).needs_confirmation, true); assert.equal(s.cols.lb_templates.t1.name, "Push A");
  assert.equal((await run(s, "save_template", { id: "t1", name: "Push A+", confirm: true })).saved, true); assert.equal(s.cols.lb_templates.t1.name, "Push A+"); assert.equal(s.cols.lb_templates.t1.exercises.length, 1);
  assert.equal((await run(s, "remove_template", { id: "t1" })).removed, false);
  assert.equal((await run(s, "remove_template", { id: "t1", confirm: true })).removed, true); assert.equal(s.cols.lb_templates.t1, undefined);
  assert.equal((await run(s, "list_exercises", { query: "lat pulldown" })).exercises.some(e => e.id === "lat-pulldown-machine"), true);
  assert.equal((await code(run(s, "no_such_tool", {}))).code, "unknown_tool");
});

test("link: one-time code, five tries, ten minutes, token only by hash, limits, revoke", async () => {
  const c = newCode(); assert.match(c, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/); assert.equal(normCode(" " + c.toLowerCase() + " "), c.replace("-", ""));
  const tok = newToken(); assert.match(tok, /^mzl_[0-9a-f]{64}$/);
  const ch = await sha256(normCode(c)), th = await sha256(tok), t0 = 1e12;
  let s = linkStart(null, { uid: "u1", email: "a@b.c", refreshToken: "r".repeat(40), codeHash: ch, now: t0 });
  assert.deepEqual(linkStatus(s, "u1"), { linked: false, waiting: true, linkedAt: null, lastUsed: null, calls: 0 }); assert.deepEqual(linkStatus(s, "u2"), { linked: false, waiting: false });
  assert.equal(JSON.stringify(s).includes(c.replace("-", "")), false, "the code itself is not stored");
  let r = linkClaim(s, { codeHash: await sha256("WRONG123"), tokenHash: th, now: t0 + 1 }); assert.equal(r.error, "wrong_code"); s = r.state;
  r = linkClaim(s, { codeHash: ch, tokenHash: th, now: t0 + 2 }); assert.equal(r.ok, true); s = r.state;
  assert.equal(JSON.stringify(s).includes(tok), false, "only the token's hash is stored");
  assert.equal(linkClaim(s, { codeHash: ch, tokenHash: "x", now: t0 + 3 }).error, "no_code", "a code works once");
  assert.equal(linkUse(s, { tokenHash: await sha256("mzl_other"), now: t0 + 4, day: "d" }).error, "not_linked");
  let u = linkUse(s, { tokenHash: th, now: t0 + 5, day: "d" }); assert.equal(u.ok, true); assert.equal(u.state.calls, 1);
  let m = u.state; for (let i = 1; i < LINK.perMinute; i++) m = linkUse(m, { tokenHash: th, now: t0 + 6, day: "d" }).state;
  assert.equal(linkUse(m, { tokenHash: th, now: t0 + 7, day: "d" }).error, "rate_limited"); assert.equal(linkUse(m, { tokenHash: th, now: t0 + 61e3, day: "d" }).ok, true);
  // five wrong tries cancel the code; an expired code is refused
  let x = linkStart(null, { uid: "u1", refreshToken: "r".repeat(40), codeHash: ch, now: t0 });
  for (let i = 0; i < 5; i++) { r = linkClaim(x, { codeHash: "bad" + i, tokenHash: th, now: t0 + i }); x = r.state; }
  assert.equal(r.error, "code_cancelled"); assert.equal(linkClaim(x, { codeHash: ch, tokenHash: th, now: t0 + 9 }).error, "no_code");
  x = linkStart(null, { uid: "u1", refreshToken: "r".repeat(40), codeHash: ch, now: t0 });
  assert.equal(linkClaim(x, { codeHash: ch, tokenHash: th, now: t0 + LINK.codeMs + 1 }).error, "code_expired");
  assert.equal((await code(Promise.resolve().then(() => linkStart(null, { uid: "u1", refreshToken: "short", codeHash: ch, now: t0 })))).code, "bad_request");
  // restarting pairing keeps the working token until a new one is claimed
  const again = linkStart(s, { uid: "u1", refreshToken: "n".repeat(40), codeHash: ch, now: t0 + 100 }); assert.equal(linkUse(again, { tokenHash: th, now: t0 + 101, day: "d" }).ok, true);
});

test("firestore client: values round-trip; calls carry the person's token, paths stay under users/{uid}, preconditions are sent", async () => {
  const doc = { date: "2026-12-07", kg: 85.5, n: 3, ok: true, none: null, food: [{ id: "a", w: "", sets: [1, 2.5] }], supps: { d3: false } };
  assert.deepEqual(decodeFields(encodeFields(doc)), doc);
  assert.deepEqual(encodeFields({ a: undefined, b: 1 }), { b: { integerValue: "1" } });
  const calls = [];
  const f = async (url, init) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify(/runQuery/.test(url) ? [{ document: { name: "x/y/2026-12-07", fields: encodeFields(doc), updateTime: "T1" } }, {}] : { name: "x/y/2026-12-07", fields: encodeFields(doc), updateTime: "T1" }), { status: 200 }); };
  const s = userStore({ projectId: "aziz-fitness", uid: "U1", idToken: "IDTOKEN", fetch: f });
  const g = await s.get("days", "2026-12-07"); assert.deepEqual(g.data, doc); assert.equal(g.updateTime, "T1");
  assert.equal(calls[0].url, "https://firestore.googleapis.com/v1/projects/aziz-fitness/databases/(default)/documents/users/U1/days/2026-12-07"); assert.equal(calls[0].init.headers.authorization, "Bearer IDTOKEN");
  await s.merge("days", "2026-12-07", { food: [] }, { updateTime: "T1" });
  assert.match(calls[1].url, /\?updateMask\.fieldPaths=food&currentDocument\.updateTime=T1$/); assert.equal(calls[1].init.method, "PATCH");
  await s.set("weights", "2026-12-07", { kg: 1 }, { mustNotExist: true }); assert.match(calls[2].url, /currentDocument\.exists=false$/);
  const q = await s.query("lb_workouts", { field: "start", from: 5, limit: 3 }); assert.equal(q.length, 1);
  assert.match(calls[3].url, /documents\/users\/U1:runQuery$/); assert.equal(JSON.parse(calls[3].init.body).structuredQuery.from[0].collectionId, "lb_workouts");
  for (const [c, id] of [["days", "a/b"], ["days", ".."], ["../x", "a"], ["days", ""]]) assert.equal((await code(s.get(c, id))).code, "bad_request");
  const denied = userStore({ projectId: "p", uid: "U1", idToken: "t", fetch: async () => new Response("{}", { status: 403 }) });
  assert.equal((await code(denied.get("days", "x"))).code, "not_allowed");
  const raced = userStore({ projectId: "p", uid: "U1", idToken: "t", fetch: async () => new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION" } }), { status: 400 }) });
  assert.equal(await raced.merge("days", "x", { a: 1 }, { updateTime: "T0" }), false);
  assert.equal((await code(Promise.resolve().then(() => userStore({ projectId: "p", uid: "", idToken: "t" })))).code, "not_linked");
  const ex = await exchangeRefreshToken({ apiKey: "K", refreshToken: "R", fetch: async (u, i) => { assert.match(String(u), /securetoken\.googleapis\.com\/v1\/token\?key=K$/); assert.equal(i.body, "grant_type=refresh_token&refresh_token=R"); return new Response(JSON.stringify({ id_token: "ID", user_id: "U1", refresh_token: "R2", expires_in: "3600" }), { status: 200 }); } });
  assert.equal(ex.idToken, "ID"); assert.equal(ex.uid, "U1"); assert.equal(ex.refreshToken, "R2");
  assert.equal((await code(exchangeRefreshToken({ apiKey: "K", refreshToken: "R", fetch: async () => new Response("{}", { status: 400 }) }))).code, "link_expired");
});

test("get_day totals water the way the app does: manual counter plus the smart bottle", async () => {
  const s = fakeStore({ days: { "2026-12-07": { date: "2026-12-07", food: [], water: 500, waterh: { ml: 1250, at: "2026-12-07T15:00:00.000Z", source: "google-health" } } } });
  const d = await run(s, "get_day", { date: "2026-12-07" });
  assert.equal(d.water_ml, 1750);
  assert.deepEqual(d.water, { manual_ml: 500, bottle_ml: 1250, bottle_synced_at: "2026-12-07T15:00:00.000Z", bottle_source: "google-health" });
  const e = await run(fakeStore({}), "get_day", {});
  assert.equal(e.water_ml, 0); assert.equal(e.water.bottle_synced_at, null);
});

test("get_day lists the account's fixed daily foods: only rules that are on", async () => {
  const autoFoods = { gatorade: { id: "gatorade", name: "Gatorade 1 L", slot: "Drink", kcal: 240, p: 0, c: 60, f: 0, when: "training", drink: "gatorade" }, iso: { id: "iso", name: "ISO100 scoop", kcal: 120, p: 25, c: 2, f: 0.5, when: "daily", off: true } };
  const s = fakeStore({ prefs: { main: { autoFoods, autoFoodsRetired: { adonis: "2026-12-09" } } }, days: { "2026-12-07": { date: "2026-12-07", food: [{ id: "g", name: "Gatorade 1 L", slot: "Drink", kcal: 240, p: 0, c: 60, f: 0, eaten: false, auto: "gatorade" }] } } });
  const d = await run(s, "get_day", {});
  assert.deepEqual(d.fixed_daily_foods, [{ name: "Gatorade 1 L", when: "training days", kcal: 240, protein: 0, carbs: 60, fat: 0 }]);
  assert.equal(d.eaten.kcal, 0); assert.equal(d.planned_including_not_eaten.kcal, 240); assert.equal(d.remaining.calories, 2000);
  assert.deepEqual((await run(fakeStore({}), "get_day", {})).fixed_daily_foods, []);
});
