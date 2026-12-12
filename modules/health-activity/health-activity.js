/* Activity for ChatGPT: the phone's daily activity (Samsung Health → Android Health Connect) → the person's own
 * Mizan account, so the Mizan plugin in ChatGPT can answer with real numbers.
 *
 * OFF unless three things are true, each per account:
 *   1. the feature is offered to this account (flag from the Mizan service, kept in localStorage; setFlag()),
 *   2. the person switched it on here (their consent, saved as prefs/activity.enabled),
 *   3. they allowed the data types on Health Connect's own sheet.
 * Until then nothing is read, asked or written, and html() returns "" so no card shows.
 *
 * Native side: modules/health-activity/android/HealthActivityPlugin.kt (plugin "HealthActivity": status,
 * requestAccess, read, setBackground, backgroundStatus) and ActivitySyncWorker.kt (the optional 6-hourly job).
 *
 * Writes (the account's own data, users/{uid}/…):
 *   activity/{date} = {date, steps, distanceM, activeKcal, totalKcal, exerciseMin, sessions:[{s,e,min,type,o}],
 *                      hrAvg, hrMin, hrMax, restHr, bodyFatPct, hcKg, sleepH, src:{metric:[app ids]}, at, via:"app"}
 *     A metric with no reading is left out, never 0. Steps, distance, calories and exercise time all come from
 *     ONE app (main: prefs/activity.source, or automatically Samsung Health when it shares steps), so a day is
 *     never a mix of apps; a metric that app does not share is null, and what the other apps had stays in
 *     by:{field:{app id:value}}. source "merged" = Health Connect's own mix. Sessions two apps both recorded
 *     are kept once.
 *     hcKg is only a note of what Health Connect had: weigh-ins stay in weights/{date} and are never touched.
 *   prefs/activity  = {enabled, consentAt, lastSyncAt, lastError, granted:{…}, from, background}
 *
 * Device-local state in localStorage "mizan-activity": {lastTryAt, hashes:{date:hash}, backfilled, seen:{metric:days}}.
 */
const HealthActivity = (() => {
  const KEY = "mizan-activity", FLAG_KEY = "mizan-activity-flag";
  const AUTO_GAP_MS = 15 * 60 * 1000, FLAG_CHECK_MS = 24 * 3600 * 1000;
  const FIRST_DAYS = 90, FALLBACK_DAYS = 30, ROLLING_DAYS = 3, MAX_WRITES = 100;
  const METRICS = [["steps", "Steps"], ["distance", "Distance"], ["activeCalories", "Active calories"], ["totalCalories", "Total calories burned"], ["exercise", "Exercise sessions"],
    ["heartRate", "Heart rate"], ["restingHeartRate", "Resting heart rate"], ["sleep", "Sleep"], ["weight", "Weight"], ["bodyFat", "Body fat"]];
  const SEEN_FIELD = { steps: "steps", distance: "distanceM", activeCalories: "activeKcal", totalCalories: "totalKcal", exercise: "exerciseMin", heartRate: "hrAvg", restingHeartRate: "restHr", sleep: "sleepH", weight: "hcKg", bodyFat: "bodyFatPct" };
  // Health Connect ExerciseSessionRecord types worth naming; anything else is "exercise".
  const TYPES = { 0: "other workout", 8: "cycling", 9: "stationary bike", 13: "calisthenics", 25: "elliptical", 36: "HIIT", 37: "hiking", 48: "pilates", 53: "rowing", 54: "rowing machine", 56: "running", 57: "treadmill run", 64: "football", 68: "stair climbing", 69: "stair machine", 70: "strength training", 71: "stretching", 73: "swimming", 74: "swimming", 79: "walking", 81: "weightlifting", 83: "yoga" };
  const NUM = ["steps", "distanceM", "activeKcal", "totalKcal", "exerciseMin", "hrAvg", "hrMin", "hrMax", "restHr"];
  const PICKED = ["steps", "distanceM", "activeKcal", "totalKcal", "exerciseMin"], FMT = 3;
  const APPS = { "com.sec.android.app.shealth": "Samsung Health", "com.fitbit.FitbitMobile": "Fitbit", "com.google.android.apps.fitness": "Google Fit", "android": "This phone", "com.google.android.apps.healthdata": "Health Connect", "com.garmin.android.apps.connectmobile": "Garmin Connect", "com.huami.watch.hmwatchmanager": "Zepp", "com.xiaomi.wearable": "Mi Fitness", "com.strava": "Strava", "com.azizfitness.app": "Mizan" };
  const appName = id => APPS[id] || String(id || "").split(".").filter(p => !/^(com|org|net|android|app|apps|mobile)$/i.test(p)).pop() || String(id || "");

  const z = n => String(n).padStart(2, "0");
  const localDate = d => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const r1 = n => Math.round(n * 10) / 10;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fin = v => typeof v === "number" && isFinite(v);
  const readJson = (storage, k) => { try { const j = storage && storage.getItem(k); return j ? JSON.parse(j) : {}; } catch (e) { return {}; } };
  const writeJson = (storage, k, v) => { try { storage && storage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  function errorText(e) {
    const m = String((e && e.message) || e || "");
    if (/permission|denied|SecurityException/i.test(m)) return "Health Connect access was denied. Tap Choose what to share.";
    if (/not.?installed|unavailable|SDK_UNAVAILABLE/i.test(m)) return "Health Connect is not available on this phone.";
    if (/offline|network|unreachable|Failed to fetch/i.test(m)) return "No connection. It will try again.";
    return m || "Sync failed.";
  }

  // Pure. The same workout recorded by two apps (watch + phone) is kept once: the longer one wins.
  function dedupeSessions(list) {
    const ok = (list || []).map(s => ({ id: s.id, s: +s.startMs, e: +s.endMs, type: s.type, o: s.origin || "" })).filter(s => fin(s.s) && fin(s.e) && s.e - s.s >= 60000).sort((a, b) => (b.e - b.s) - (a.e - a.s));
    const kept = [];
    for (const s of ok) {
      const dup = kept.some(k => (k.id && k.id === s.id) || (Math.min(k.e, s.e) - Math.max(k.s, s.s)) > 0.5 * (s.e - s.s));
      if (!dup) kept.push(s);
    }
    return kept.sort((a, b) => a.s - b.s);
  }

  // Pure. What the plugin's read() returned -> {date: activity doc (without at / via)}.
  function buildDocs(read, opts) {
    const o = opts || {}, out = {};
    const day = d => (out[d] = out[d] || { date: d, src: {} });
    const days = (read && read.days) || {};
    for (const d of Object.keys(days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      const x = days[d] || {}; let any = false; const doc = { date: d, src: {} };
      NUM.forEach(k => { if (fin(+x[k]) && x[k] !== null && x[k] !== "") { doc[k] = +x[k]; any = true; } });
      // one app's numbers: what the main app did not share is written as null so an older mixed value is cleared
      if (x.by && typeof x.by === "object") {
        const by = {};
        PICKED.forEach(k => { const m = x.by[k]; if (!m || typeof m !== "object") return; const o2 = {}; Object.keys(m).slice(0, 6).forEach(a => { if (fin(+m[a]) && m[a] !== null) o2[String(a)] = +m[a]; }); if (Object.keys(o2).length) { by[k] = o2; any = true; } });
        if (Object.keys(by).length) doc.by = by;
        if (typeof x.main === "string" && x.main) { doc.main = x.main; PICKED.forEach(k => { if (by[k] && doc[k] === undefined) doc[k] = null; }); }
      }
      if (x.src && typeof x.src === "object") Object.keys(x.src).forEach(k => { if (Array.isArray(x.src[k]) && x.src[k].length) doc.src[k] = x.src[k].slice(0, 6).map(String); });
      if (any) out[d] = doc;
    }
    const sess = dedupeSessions(read && read.sessions), byDay = {};
    sess.forEach(s => { const d = localDate(new Date(s.s)); (byDay[d] = byDay[d] || []).push(s); });
    Object.keys(byDay).forEach(d => {
      const doc = day(d);
      doc.sessions = byDay[d].slice(0, 12).map(s => ({ s: s.s, e: s.e, min: Math.round((s.e - s.s) / 60000), type: TYPES[s.type] || "exercise", o: s.o }));
      if (doc.exerciseMin === undefined) doc.exerciseMin = doc.sessions.reduce((a, s) => a + s.min, 0);
      if (!doc.src.exercise) doc.src.exercise = [...new Set(doc.sessions.map(s => s.o).filter(Boolean))];
    });
    // body fat: the day's last reading. weight: the day's first (the morning one), kept as a note only.
    const fat = {}; ((read && read.bodyFat) || []).filter(r => fin(+r.timeMs) && +r.pct > 2 && +r.pct < 70).sort((a, b) => a.timeMs - b.timeMs).forEach(r => { fat[localDate(new Date(+r.timeMs))] = r; });
    Object.keys(fat).forEach(d => { const doc = day(d); doc.bodyFatPct = r1(+fat[d].pct); doc.src.fat = [String(fat[d].origin || "")]; });
    const kg = {}; ((read && read.weights) || []).filter(r => fin(+r.timeMs) && +r.kg >= 30 && +r.kg <= 300).sort((a, b) => b.timeMs - a.timeMs).forEach(r => { kg[localDate(new Date(+r.timeMs))] = r; });
    Object.keys(kg).forEach(d => { const doc = day(d); doc.hcKg = Math.round(+kg[d].kg * 100) / 100; doc.src.kg = [String(kg[d].origin || "")]; });
    const sleep = o.sleepByDay ? o.sleepByDay((read && read.sleep) || []) : {};
    Object.keys(sleep).forEach(d => { const doc = day(d); doc.sleepH = sleep[d].hours; doc.src.sleep = [String(sleep[d].origin || "")]; });
    return out;
  }
  const hashOf = doc => JSON.stringify(doc);

  /**
   * opts: plugin (Capacitor.Plugins.HealthActivity), storage, now(), uid() -> current account id or null,
   *   getMeta() -> prefs/activity doc, putMeta(doc), cloud {set(date, doc) merge-write, removeAll() -> count},
   *   auth() -> {refreshToken, apiKey, projectId, uid} for the background job, sleepByDay(sessions), onChange().
   */
  function create(opts) {
    const o = opts || {}, storage = o.storage, plugin = o.plugin || null;
    const now = () => (o.now ? o.now() : Date.now());
    const uid = () => (o.uid ? o.uid() : null);
    const meta = () => (o.getMeta && o.getMeta()) || {};
    const state = () => { const s = readJson(storage, KEY); return s.uid && s.uid !== uid() ? {} : s; };
    const save = patch => { const s = Object.assign(state(), patch, { uid: uid() }); writeJson(storage, KEY, s); return s; };
    const putMeta = async patch => { if (o.putMeta) await o.putMeta(Object.assign({}, meta(), patch)); };
    let busy = null, sure = false;

    // -- the per-account switch from the Mizan service
    const flag = () => { const f = readJson(storage, FLAG_KEY); const u = uid(); return !!(u && f.uid === u && f.on); };
    const flagStale = () => { const f = readJson(storage, FLAG_KEY); return !f.at || now() - f.at > FLAG_CHECK_MS; };
    function setFlag(on) {
      const u = uid(); if (!u) return;
      const was = flag(); writeJson(storage, FLAG_KEY, { uid: u, on: !!on, at: now() });
      if (was && !on) stopBackground();     // rollback from the service: stop reading at once; saved data stays until deleted
    }
    const offered = () => !!plugin && flag();
    const enabled = () => offered() && meta().enabled === true;

    async function stopBackground() { try { if (plugin && plugin.setBackground) await plugin.setBackground({ enabled: false }); } catch (e) {} }

    async function sync(req) {
      const r = req || {};
      if (!enabled()) return { skipped: "off" };
      if (!o.cloud || !uid()) return { skipped: "signed_out" };
      if (busy) return busy;
      busy = (async () => {
        const t = now(); save({ lastTryAt: t });
        try {
          const st = await plugin.status();
          if (!st || st.available !== "available") throw new Error("Health Connect unavailable");
          const granted = st.granted || {};
          if (!METRICS.some(([k]) => granted[k])) { await putMeta({ granted, lastError: "Nothing is allowed in Health Connect yet." }); return { error: "Nothing is allowed in Health Connect yet. Tap Choose what to share." }; }
          const s0 = state();
          const want = sourceChoice(), source = want === "auto" ? (s0.autoSource || "") : want;
          // a new main app or a new document format rewrites the whole history once
          const redo = s0.fmt !== FMT || (s0.srcUsed || "auto") !== want;
          let days = r.days || (s0.backfilled && !redo ? ROLLING_DAYS : FIRST_DAYS);
          let read = await plugin.read({ startMs: t - days * 86400000, endMs: t, source });
          // Without the history permission Health Connect refuses data older than 30 days: read what it allows.
          if (days > FALLBACK_DAYS && read && Array.isArray(read.errors) && read.errors.length) { days = FALLBACK_DAYS; read = await plugin.read({ startMs: t - days * 86400000, endMs: t, source }); }
          const docs = buildDocs(read, { sleepByDay: o.sleepByDay });
          const hashes = Object.assign({}, s0.hashes), dates = Object.keys(docs).sort().reverse();
          let written = 0;
          for (const d of dates) {
            const h = hashOf(docs[d]); if (hashes[d] === h) continue;
            if (written >= MAX_WRITES) break;
            await o.cloud.set(d, Object.assign({}, docs[d], { at: t, via: "app" }));
            hashes[d] = h; written++;
          }
          const keep = localDate(new Date(t - 100 * 86400000)); Object.keys(hashes).forEach(d => { if (d < keep) delete hashes[d]; });
          const seen = {}; METRICS.forEach(([k]) => { seen[k] = dates.filter(d => docs[d][SEEN_FIELD[k]] != null).length; });
          const main = (read && typeof read.mainSource === "string" && read.mainSource) || "";
          const apps = new Set(s0.apps || []); dates.forEach(d => { const by = docs[d].by || {}; Object.keys(by).forEach(k => Object.keys(by[k]).forEach(a => apps.add(a))); });
          // metrics some other app has but the main app never shared in this read
          const gaps = main && days >= FALLBACK_DAYS ? PICKED.filter(k => dates.some(d => docs[d].by && docs[d].by[k]) && !dates.some(d => docs[d][k] != null)) : (s0.gaps || []);
          const from = dates.length ? dates[dates.length - 1] : null, m = meta();
          const errs = (read && Array.isArray(read.errors) ? read.errors : []).slice(0, 3).join("; ");
          const full = written < MAX_WRITES || dates.every(d => hashes[d] === hashOf(docs[d]));
          save({ hashes, backfilled: true, seen: days >= FALLBACK_DAYS || !s0.seen ? seen : s0.seen, span: Math.max(days, s0.span || 0), apps: [...apps].slice(0, 12), gaps,
            main: main || (want === "merged" ? "" : s0.main || ""), autoSource: want === "auto" && days >= FALLBACK_DAYS && main ? main : s0.autoSource,
            fmt: full ? FMT : s0.fmt, srcUsed: full ? want : s0.srcUsed });
          const patch = { lastSyncAt: t, lastVia: "app", lastError: errs || "", granted };
          if (main && m.mainSource !== main) patch.mainSource = main; else if (!main && want === "merged" && m.mainSource) patch.mainSource = "";
          if (from && (!m.from || from < m.from)) patch.from = from;
          // prefs/activity is only rewritten when something a reader cares about moved, at most hourly otherwise
          if (written || patch.mainSource !== undefined || !m.lastSyncAt || t - m.lastSyncAt > 3600000 || (m.lastError || "") !== patch.lastError || JSON.stringify(m.granted || {}) !== JSON.stringify(granted)) await putMeta(patch);
          return { written, days: dates.length, granted, error: errs || undefined };
        } catch (e) {
          const msg = errorText(e);
          try { await putMeta({ lastError: msg }); } catch (e2) {}
          return { error: msg };
        } finally { busy = null; if (o.onChange) o.onChange(); }
      })();
      return busy;
    }

    function autoSync() {
      if (!enabled()) return Promise.resolve({ skipped: "off" });
      const s = state(); if (s.lastTryAt && now() - s.lastTryAt < AUTO_GAP_MS) return Promise.resolve({ skipped: "recent" });
      return sync({});
    }

    // Which app the numbers come from: "auto" (Samsung Health when it shares steps), an app id, or "merged".
    const sourceChoice = () => { const v = meta().source; return typeof v === "string" && v ? v : "auto"; };
    async function setSource(v) {
      if (!enabled()) return { skipped: "off" };
      const next = v === "merged" || v === "auto" ? v : String(v || "auto").slice(0, 120);
      await putMeta({ source: next });
      return sync({ days: FIRST_DAYS });
    }

    // The person's yes: recorded first, then Health Connect's own sheet, then the first read.
    async function enable() {
      if (!offered()) return { error: "Not available on this account." };
      if (!uid() || !o.cloud) return { error: "Sign in to your Mizan account first." };
      const st = await plugin.status().catch(() => null);
      if (!st || st.available !== "available") return { error: "Health Connect is not available on this phone." };
      await putMeta({ enabled: true, consentAt: new Date(now()).toISOString(), v: 1 });
      const after = await plugin.requestAccess({ set: "data" }).catch(() => null);
      if (after && after.granted) await putMeta({ granted: after.granted });
      save({ backfilled: false, lastTryAt: 0 });
      return sync({ days: FIRST_DAYS });
    }
    async function chooseAccess() { if (!enabled()) return { skipped: "off" }; await plugin.requestAccess({ set: "data" }).catch(() => null); save({ backfilled: false }); return sync({ days: FIRST_DAYS }); }
    async function disable() { await stopBackground(); await putMeta({ enabled: false, background: false, disabledAt: new Date(now()).toISOString() }); save({ hashes: {}, backfilled: false }); if (o.onChange) o.onChange(); return { ok: true }; }
    async function setBackground(on) {
      if (!enabled()) return { skipped: "off" };
      if (!on) { await stopBackground(); await putMeta({ background: false }); return { background: false }; }
      const st = await plugin.requestAccess({ set: "extras" }).catch(() => null);
      const g = (st && st.granted) || {};
      if (!g.background) { await putMeta({ background: false, granted: Object.assign({}, meta().granted, g) }); return { background: false, error: "Background reading was not allowed in Health Connect, so Mizan syncs when you open it." }; }
      const a = o.auth ? await o.auth() : null;
      if (!a || !a.refreshToken || !a.apiKey || !a.projectId || !a.uid) return { background: false, error: "Sign in to your Mizan account first." };
      const want = sourceChoice();
      await plugin.setBackground({ enabled: true, refreshToken: a.refreshToken, apiKey: a.apiKey, projectId: a.projectId, uid: a.uid, source: want === "auto" ? (state().autoSource || "") : want });
      await putMeta({ background: true, granted: Object.assign({}, meta().granted, g) });
      if (g.history && !state().historyRead) { save({ backfilled: false, historyRead: true }); sync({ days: FIRST_DAYS }); }
      return { background: true };
    }
    // Delete everything this feature saved, and switch it off. Two taps (askDelete() then deleteData()).
    function askDelete() { sure = true; setTimeout(() => { sure = false; }, 6000); if (o.onChange) o.onChange(); }
    async function deleteData() {
      await stopBackground();
      let n = 0; try { n = o.cloud ? await o.cloud.removeAll() : 0; } catch (e) { return { error: errorText(e) }; }
      sure = false; writeJson(storage, KEY, {});
      if (o.putMeta) await o.putMeta({ enabled: false, deletedAt: new Date(now()).toISOString() });
      if (o.onChange) o.onChange();
      return { removed: n };
    }
    // Signing out or switching account must not leave a job running under the old sign-in.
    async function accountChanged() { const s = readJson(storage, KEY); if (s.uid && s.uid !== uid()) { await stopBackground(); writeJson(storage, KEY, {}); } }

    const when = t => { if (!t) return "never"; const d = new Date(t), today = localDate(new Date(now())) === localDate(d); return (today ? "today " : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " ") + z(d.getHours()) + ":" + z(d.getMinutes()); };
    // "2026-09-09" read like a wrong date to Aziz (10 Dec): say how far back the saved history goes instead.
    const span = from => { const d = Math.round((Date.parse(localDate(new Date(now())) + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 864e5) + 1; return d > 0 ? `last ${d} day${d === 1 ? "" : "s"}` : "from today"; };
    const LABEL = { steps: "steps", distanceM: "distance", activeKcal: "active calories", totalKcal: "total calories burned", exerciseMin: "exercise time" };
    function sourceHtml(m, s) {
      const want = sourceChoice(), main = s.main || m.mainSource || "";
      const ids = [...new Set([].concat(s.apps || [], main ? [main] : [], want !== "auto" && want !== "merged" ? [want] : []))].filter(a => a !== "com.azizfitness.app");
      if (!ids.length) return "";
      const chip = (v, text) => `<button class="btn ${want === v ? "" : "ghost"} small" data-act="hactsrc" data-v="${esc(v)}" aria-pressed="${want === v}">${esc(text)}</button>`;
      const gaps = (s.gaps || []).map(k => LABEL[k]).filter(Boolean);
      return `<p style="font-size:.9rem;margin-bottom:4px"><b>Numbers come from:</b> ${want === "merged" ? "Health Connect's own mix of apps" : esc(appName(main) || "…")}</p>
        <div class="row" style="flex-wrap:wrap">${chip("auto", "Automatic")}${ids.map(a => chip(a, appName(a))).join("")}${chip("merged", "Mix")}</div>
        <p class="muted" style="font-size:.8rem">Steps, distance, calories and exercise time are all taken from this one app, so a day is never a mix of apps. Automatic uses Samsung Health when it shares your steps.${gaps.length && want !== "merged" ? ` ${esc(appName(main))} does not share ${esc(gaps.join(", "))} with Health Connect, so ${gaps.length === 1 ? "that is" : "those are"} left empty instead of borrowed from another app.` : ""}</p>`;
    }
    function html() {
      if (!offered()) return "";
      const m = meta(), s = state();
      const what = "steps, distance, calories burned, exercise sessions, heart rate, sleep, weight and body fat";
      if (!m.enabled) return `<p class="muted" style="font-size:.9rem">Lets the Mizan plugin in ChatGPT use your real activity: ${what}, read from Samsung Health through Health Connect. Mizan only reads; it never writes to Samsung Health.</p>
        <p class="muted" style="font-size:.85rem">Off until you switch it on. Your phone then asks which of these Mizan may read. The numbers are saved in your own Mizan account, where only you and the ChatGPT plugin you connected can read them. You can switch it off or delete them here at any time. Your targets are never changed by this.</p>
        <div class="row"><button class="btn small" data-act="hacton">Switch on</button></div>`;
      const g = m.granted || {}, seen = s.seen || {};
      const rows = METRICS.map(([k, label]) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0;font-size:.88rem"><span>${label}</span><span class="${g[k] && seen[k] ? "" : "muted"}">${!g[k] ? "not allowed" : seen[k] ? `${seen[k]} day${seen[k] === 1 ? "" : "s"}` : s.backfilled ? "nothing in Health Connect" : "…"}</span></div>`).join("");
      return `<p style="font-size:.9rem" id="hactStatus"><b>On.</b> Last synced ${esc(when(m.lastSyncAt))}${m.lastVia === "background" ? " (in the background)" : ""}${m.from ? ` · ${esc(span(m.from))}` : ""}.</p>
        ${m.lastError ? `<p class="muted" style="font-size:.85rem">${esc(m.lastError)}</p>` : ""}
        <div class="card" style="padding:10px 12px">${rows}</div>
        <p class="muted" style="font-size:.8rem">"Nothing in Health Connect" means Samsung Health or your watch does not share that type. Calories burned are your watch's estimate.</p>
        ${sourceHtml(m, s)}
        <label class="set-switch" style="display:flex;align-items:center;gap:10px;font-size:.9rem;padding:4px 0"><input type="checkbox" data-act="hactbg" ${m.background ? "checked" : ""}> <span>Keep it fresh when Mizan is closed<small class="muted" style="display:block;font-size:.8rem">A small sync about every 6 hours. Your phone asks for background access first.</small></span></label>
        <div class="row"><button class="btn small" data-act="hactsync">Sync now</button><button class="btn ghost small" data-act="hactperm">Choose what to share</button></div>
        <div class="row"><button class="btn ghost small" data-act="hactoff">Switch off</button><button class="btn ghost small" data-act="hactdel">${sure ? "Tap again to delete" : "Delete synced activity"}</button></div>`;
    }

    return { offered, enabled, flag, flagStale, setFlag, sync, autoSync, enable, chooseAccess, disable, setBackground, setSource, sourceChoice, askDelete, deleteData, accountChanged, html,
      sure: () => sure, status: () => Object.assign({ offered: offered(), enabled: enabled() }, state(), { meta: meta() }) };
  }

  return { create, buildDocs, dedupeSessions, appName, METRICS, KEY, FLAG_KEY };
})();
if (typeof module !== "undefined" && module.exports) module.exports = HealthActivity;
