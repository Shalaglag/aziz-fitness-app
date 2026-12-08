/* Health Connect → sleep hours and morning weight, no typing.
 *
 * Flow: Samsung Health / Galaxy Watch / a smart scale's app → Android Health Connect
 * (SleepSessionRecord, WeightRecord) → this module. Read only, no network. The native side is the
 * shared plugin (modules/health-connect/android/HealthConnectPlugin.kt): hasBodyAccess(),
 * requestBodyAccess(), readSleep({startMs,endMs}), readWeight({startMs,endMs}). Without the plugin
 * (web copy, iPhone) every call is a no-op and the two boxes stay hand-typed.
 *
 * What it writes (only what the person has not typed themselves):
 *   days/{date}.sleep = hours to the minute (two decimals), days/{date}.sleepSrc = {source:"health-connect", at, origin}
 *     - the night belongs to the day you woke up; naps and split nights that end that day are added;
 *       two apps recording the same night (phone + watch) are not added: the app with the most sleep wins.
 *     - a day whose hours were typed by hand is never touched; a synced night the person cleared stays
 *       cleared (sleepSrc {source:"manual", cleared:true}); an empty box with nothing typed is filled.
 *   weights/{date} = {date, kg, source:"health-connect", origin, at}
 *     - the first weigh-in of the day (the morning one); a date that already has a hand-typed weigh-in
 *       is never touched; a synced one the person removed stays removed (localStorage list).
 *
 * Device-local state in localStorage "aziz-hc-body": {lastSyncAt, lastError, lastResult, removed:{date:1}}.
 */
const HealthConnectBody = (() => {
  const KEY = "aziz-hc-body";
  const SOURCE = "health-connect";
  const LOOKBACK_DAYS = 14;
  const AUTO_MIN_GAP_MS = 60 * 1000;
  const MIN_SESSION_MS = 10 * 60 * 1000;   // shorter "sleep" is a watch glitch
  const MAX_SLEEP_H = 16, MIN_KG = 30, MAX_KG = 300;

  const z = n => String(n).padStart(2, "0");
  const localDate = d => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const r1 = n => Math.round(n * 10) / 10;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const APP_NAMES = { "com.sec.android.app.shealth": "Samsung Health", "com.samsung.android.wear.shealth": "Galaxy Watch", "com.google.android.apps.fitness": "Google Fit", "com.fitbit.FitbitMobile": "Fitbit", "com.google.android.apps.healthdata": "Health Connect", "com.garmin.android.apps.connectmobile": "Garmin Connect", "com.xiaomi.wearable": "Mi Fitness", "com.withings.wiscale2": "Withings", "com.renpho.health": "Renpho" };
  const appName = pkg => APP_NAMES[pkg] || String(pkg || "").split(".").slice(-1)[0] || "Health Connect";

  function readState(storage) { try { const j = storage && storage.getItem(KEY); return j ? JSON.parse(j) : {}; } catch (e) { return {}; } }
  function writeState(storage, st) { try { storage && storage.setItem(KEY, JSON.stringify(st)); } catch (e) {} }
  function errorText(e) {
    const m = String((e && e.message) || e || "");
    if (/permission|denied|SecurityException/i.test(m)) return "Health Connect access was denied. Tap Allow access, or open Health Connect → App permissions.";
    if (/not.?installed|unavailable|SDK_UNAVAILABLE/i.test(m)) return "Health Connect is not installed on this phone.";
    return m || "Sync failed.";
  }

  // Pure: sessions → {date: {hours, origin}}. The night counts for the local day it ended on.
  function sleepByDay(sessions) {
    const per = {};
    for (const s of sessions || []) {
      const start = +s.startMs, end = +s.endMs;
      if (!isFinite(start) || !isFinite(end) || end - start < MIN_SESSION_MS) continue;
      const asleep = isFinite(+s.asleepMs) && +s.asleepMs > 0 ? Math.min(+s.asleepMs, end - start) : end - start;
      const date = localDate(new Date(end)), o = s.origin || "";
      ((per[date] = per[date] || {})[o] = (per[date][o] || 0) + asleep);
    }
    const out = {};
    for (const date of Object.keys(per)) {
      const best = Object.entries(per[date]).sort((a, b) => b[1] - a[1])[0];
      const hours = Math.round(Math.round(best[1] / 60000) / 60 * 100) / 100;   // to the minute (6 h 20 m = 6.33)
      if (hours > 0 && hours <= MAX_SLEEP_H) out[date] = { hours, origin: best[0] };
    }
    return out;
  }

  // Pure: records → {date: {kg, origin}}, the first reading of each local day.
  function weightByDay(records) {
    const out = {};
    for (const r of (records || []).slice().sort((a, b) => a.timeMs - b.timeMs)) {
      const kg = r1(+r.kg);
      if (!isFinite(+r.timeMs) || !(kg >= MIN_KG && kg <= MAX_KG)) continue;
      const date = localDate(new Date(+r.timeMs));
      if (!out[date]) out[date] = { kg, origin: r.origin || "" };
    }
    return out;
  }

  // Pure: the day doc after a synced night. Same object back when nothing changes.
  function applySleep(day, row, now = new Date()) {
    const src = day && day.sleepSrc;
    // A night estimated from phone use (modules/phone-sleep) is a guess: a recorded night replaces it.
    const typed = day && day.sleep != null && !(src && (src.source === SOURCE || src.source === "phone-estimate"));
    // "manual" blocks only with a typed value, or when the person cleared a synced night (cleared: true).
    if (typed || (src && src.source === "manual" && (day.sleep != null || src.cleared))) return day;
    if (src && src.source === SOURCE && day.sleep === row.hours) return day;
    return Object.assign({}, day, { sleep: row.hours, sleepSrc: { source: SOURCE, at: now.toISOString(), origin: row.origin } });
  }

  // Pure: the weights doc to save for a date, or null to leave it alone.
  function applyWeight(cur, date, row, removed, now = new Date()) {
    if (removed && removed[date]) return null;
    if (cur && cur.source !== SOURCE) return null;        // typed by hand
    if (cur && cur.kg === row.kg) return null;             // unchanged
    return { date, kg: row.kg, source: SOURCE, origin: row.origin, at: now.toISOString() };
  }

  const isSyncedSleep = day => !!(day && day.sleepSrc && day.sleepSrc.source === SOURCE && day.sleep != null);
  const isSyncedWeight = w => !!(w && w.source === SOURCE);

  function create({ plugin, getDay, getWeight, put, storage, now = () => new Date(), onChange } = {}) {
    let st = readState(storage);
    let hc = { status: null, sleep: null, weight: null };
    let busy = null, lastAuto = 0;
    const save = () => writeState(storage, st);
    const emit = () => { try { onChange && onChange(status()); } catch (e) {} };

    function status() {
      let state;
      if (!plugin || typeof plugin.readSleep !== "function" && typeof plugin.hasBodyAccess !== "function") state = "no-plugin";
      else if (hc.status === "not_installed") state = "not-installed";
      else if (hc.status === "not_supported") state = "not-supported";
      else if (hc.sleep === false && hc.weight === false) state = "needs-permission";
      else if (hc.sleep || hc.weight) state = st.lastError ? "error" : "ready";
      else state = "unknown";
      return { state, busy: !!busy, sleep: hc.sleep === true, weight: hc.weight === true, lastSyncAt: st.lastSyncAt || null, lastError: st.lastError || null, lastResult: st.lastResult || null };
    }

    async function probe() {
      if (!plugin) return status();
      try {
        const a = await plugin.isAvailable();
        hc.status = (a && a.status) || "not_supported";
        if (hc.status === "available") { const p = await plugin.hasBodyAccess(); hc.sleep = !!(p && p.sleep); hc.weight = !!(p && p.weight); }
      } catch (e) { hc.status = "not_supported"; st.lastError = errorText(e); }
      return status();
    }

    async function requestAccess() {
      if (!plugin) return false;
      await probe();
      if (hc.status !== "available") return false;
      try { await plugin.requestBodyAccess(); } catch (e) { st.lastError = errorText(e); save(); }
      await probe(); emit();
      return hc.sleep === true || hc.weight === true;
    }

    async function openSettings() { if (plugin) { try { await plugin.openSettings(); } catch (e) {} } }

    async function run(reason) {
      const t = now(), today = localDate(t);
      await probe();
      if (hc.status !== "available") return { mode: "skipped", error: hc.status === "not_installed" ? "not-installed" : "not-supported" };
      if (!hc.sleep && !hc.weight && reason === "manual") await requestAccess();
      if (!hc.sleep && !hc.weight) return { mode: "skipped", error: "needs-permission" };
      const range = { startMs: new Date(t.getFullYear(), t.getMonth(), t.getDate() - (LOOKBACK_DAYS - 1)).getTime() - 12 * 3600000, endMs: t.getTime() };
      const res = { mode: "read", sleepDays: 0, weightDays: 0, sleepToday: null, weightToday: null };
      try {
        if (hc.sleep) {
          const sessions = ((await plugin.readSleep(range)) || {}).sessions || [];
          // What Health Connect actually handed over, kept so an empty box can say why (shown on Today and in Settings).
          const latest = sessions.slice().sort((a, b) => b.endMs - a.endMs)[0];
          res.sleepSeen = sessions.length;
          res.sleepLatest = latest ? { startMs: +latest.startMs, endMs: +latest.endMs, origin: latest.origin || "" } : null;
          const nights = sleepByDay(sessions);
          for (const date of Object.keys(nights)) {
            if (date > today) continue;
            const before = getDay(date), after = applySleep(before, nights[date], t);
            if (after !== before) { res.sleepDays++; put("days", date, after, { quiet: true }); }
            if (date === today && isSyncedSleep(after)) res.sleepToday = after.sleep;
          }
        }
        if (hc.weight) {
          const days = weightByDay(((await plugin.readWeight(range)) || {}).records);
          for (const date of Object.keys(days)) {
            if (date > today) continue;
            const doc = applyWeight(getWeight(date), date, days[date], st.removed, t);
            if (doc) { res.weightDays++; put("weights", date, doc, { quiet: true }); if (date === today) res.weightToday = doc.kg; }
          }
        }
      } catch (e) {
        st.lastError = errorText(e); st.lastSyncAt = t.toISOString(); save();
        return { mode: "read", error: st.lastError };
      }
      res.changed = res.sleepDays + res.weightDays;
      st.lastError = null; st.lastSyncAt = t.toISOString(); st.lastResult = Object.assign({ reason }, res); save();
      return res;
    }

    async function syncNow({ reason = "manual" } = {}) {
      if (!plugin) return { mode: "skipped", error: "no-plugin" };
      if (busy) return busy;
      busy = run(reason).finally(() => { busy = null; emit(); });
      emit();
      return busy;
    }
    async function autoSync() {
      if (!plugin) return { mode: "skipped", error: "no-plugin" };
      const t = now().getTime();
      if (t - lastAuto < AUTO_MIN_GAP_MS) return { mode: "skipped", error: "throttled" };
      lastAuto = t;
      return syncNow({ reason: "auto" });
    }

    // The person removed a synced weigh-in: do not bring it back on the next sync.
    function dismissWeight(date) { st.removed = Object.assign({}, st.removed, { [date]: 1 }); const keep = Object.keys(st.removed).sort().slice(-60); st.removed = Object.fromEntries(keep.map(k => [k, 1])); save(); }
    function restoreWeight(date) { if (st.removed && st.removed[date]) { delete st.removed[date]; save(); } }

    const fmtTime = iso => { if (!iso) return "never"; const d = new Date(iso), n = now(); const tm = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); return d.toDateString() === n.toDateString() ? tm : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${tm}`; };

    // Why a connected sleep box is empty, from what the last read returned.
    function emptyWhy() {
      const lr = st.lastResult || {};
      if (st.lastError) return `Could not read sleep: ${st.lastError}`;
      if (!lr.sleepSeen) return "Connected, but Health Connect gave Mizan no sleep at all for the last 14 days. Samsung Health has not passed it on yet: open Samsung Health, tap Record this time if it only suggests one, and give it a few minutes.";
      const l = lr.sleepLatest, f = ms => new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      return `Connected. The newest sleep Health Connect has is ${f(l.startMs)} to ${f(l.endMs)} from ${appName(l.origin)} (${lr.sleepSeen} in 14 days), nothing for this night yet.`;
    }

    // One muted line under the sleep box / the weigh-in box on Today.
    function sleepNote(day) {
      const s = status();
      if (s.state === "no-plugin" || s.state === "not-supported") return "";
      if (isSyncedSleep(day)) return `<p class="muted hcb-note" style="font-size:.82rem;margin:4px 0 0">From ${esc(appName(day.sleepSrc.origin))}. Type over it to change it.</p>`;
      if (!s.sleep && s.state !== "not-installed") return `<p class="muted hcb-note" style="font-size:.82rem;margin:4px 0 0"><button class="unitbtn" style="text-transform:none" data-act="hcbodyperm">Fill this in from Samsung Health</button></p>`;
      // Allowed, but Health Connect has no night for this day: say so, or an empty box looks like a broken sync.
      // Without a watch Samsung Health only suggests a sleep time; it is saved (and shared) after "Record this time".
      if (s.sleep && (!day || day.sleep == null) && s.lastSyncAt) return `<p class="muted hcb-note" style="font-size:.82rem;margin:4px 0 0">${esc(emptyWhy())} <button class="unitbtn" style="text-transform:none" data-act="hcbodysync">Check again</button></p>`;
      return "";
    }
    function weightNote(w) {
      const s = status();
      if (s.state === "no-plugin" || s.state === "not-supported") return "";
      if (isSyncedWeight(w)) return `<p class="muted hcb-note" style="font-size:.82rem;margin:4px 0 0">From ${esc(appName(w.origin))}. Update to change it.</p>`;
      return "";   // no prompt here: most people type their weight; the switch lives in Settings › Health Connect
    }

    // Settings → Health Connect.
    function guideHTML() {
      const s = status();
      if (s.state === "no-plugin") return "";
      const on = [s.sleep && "sleep", s.weight && "weight"].filter(Boolean).join(" and ");
      const head = s.state === "not-installed" ? "Health Connect is not installed on this phone."
        : s.state === "not-supported" ? "Health Connect is not supported on this phone."
        : s.state === "error" ? `Health Connect: ${esc(s.lastError)}`
        : on ? `On for ${on}. Last sync ${fmtTime(s.lastSyncAt)}.${s.sleep && s.lastResult ? ` Sleep records read: ${s.lastResult.sleepSeen || 0}.` : ""}` : "Off. Tap Allow access to turn it on.";
      return `<details><summary>Sleep and weight from the phone (Health Connect)</summary>
        <p class="muted" style="font-size:.85rem;margin:6px 0">${head}</p>
        <div class="row">
          ${s.sleep && s.weight ? "" : `<button class="btn small" data-act="hcbodyperm">Allow access</button>`}
          ${s.sleep || s.weight ? `<button class="btn ghost small" data-act="hcbodysync" ${s.busy ? "disabled" : ""}>Sync now</button>` : ""}
          ${s.state === "not-installed" ? "" : `<button class="btn ghost small" data-act="hcstepssettings">Health Connect settings</button>`}
        </div>
        <ol class="muted" style="font-size:.85rem;padding-left:18px;margin:6px 0;display:flex;flex-direction:column;gap:4px">
          <li><b>Let Samsung Health share them.</b> Samsung Health → Settings → <b>Health Connect</b> → turn on <i>Sleep</i> and <i>Weight</i>. A smart scale works when its app writes weight to Samsung Health or Health Connect.</li>
          <li>Here, tap <b>Allow access</b> and allow <i>Sleep</i> and <i>Weight</i> (read only). You can allow just one.</li>
          <li>After that last night's hours and the morning's first weigh-in fill in each time you open the app. The last ${LOOKBACK_DAYS} days are checked.</li>
          <li><b>Your own numbers win.</b> Anything you typed is never replaced, and a synced weigh-in you remove stays removed.</li>
        </ol>
      </details>`;
    }

    return { status, probe, requestAccess, openSettings, syncNow, autoSync, dismissWeight, restoreWeight, sleepNote, weightNote, guideHTML, state: () => Object.assign({}, st) };
  }

  return { KEY, SOURCE, LOOKBACK_DAYS, sleepByDay, weightByDay, applySleep, applyWeight, isSyncedSleep, isSyncedWeight, create, appName };
})();
if (typeof module !== "undefined" && module.exports) module.exports = HealthConnectBody;
