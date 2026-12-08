/* Sleep estimated from phone use: last night's sleep is the long stretch in which the phone was not used.
 * Aziz, Dec 8 2026: Samsung Health only suggests sleep without a watch, and he does not want to tap
 * "Record this time" every morning.
 *
 * Opt-in and per phone (localStorage "mizan-phone-sleep" {on}). It needs Android's "usage access", which
 * the person turns on once on the system page the switch opens. The native side (android/PhoneSleepPlugin.kt,
 * plugin `PhoneSleep`) only returns screen on/off and unlock/lock times; the maths is here, on the phone, and
 * only the hours number is saved.
 *
 * How the night is worked out (estimate()):
 *   - "use" = unlocked until the screen goes off (screen on/off when the phone has no lock). A screen that
 *     lights up for a notification without being unlocked is not use. Uses less than 5 minutes apart are one.
 *   - the night is the longest stretch without use (3 h or more) that ends between 3:00 and 15:00 of the day,
 *     looking back to 18:00 the evening before.
 *   - a wake-up from 1:00 on in which the phone was used for up to 45 minutes, with at least an hour without
 *     use on its other side, joins the two halves into one night; the minutes on the phone are taken off.
 *     (Before 1:00 it is read as going to bed, so a quiet evening is not counted as sleep.)
 *   - awake without touching the phone counts as sleep (it cannot be seen).
 *
 * What it writes: days/{date}.sleep = hours to the minute (two decimals, 6 h 20 m = 6.33) and
 *   sleepSrc = {source:"phone-estimate", at, from, to, awakeMin}.
 * Never over a typed value, never over a night Health Connect recorded (that one replaces the estimate), and
 * a night the person cleared stays cleared (sleepSrc {source:"manual", cleared:true}).
 *
 * API: estimate(events, wakeDate, nowMs) and applySleep(day, est, now) (pure); create({plugin, getDay, put,
 * storage, now, onChange}) → settings(), turnOn(), turnOff(), autoSync(), syncNow(), note(day), guideHTML().
 */
const PhoneSleep = (() => {
  const KEY = "mizan-phone-sleep", SOURCE = "phone-estimate";
  const MIN = 60000, HOUR = 3600000;
  const JOIN_USE = 5 * MIN, MIN_NIGHT = 3 * HOUR, MAX_WAKE = 45 * MIN, MIN_HALF = 60 * MIN, MAX_NIGHT = 14 * HOUR;
  const AUTO_MIN_GAP_MS = 60 * 1000;

  const z = n => String(n).padStart(2, "0");
  const localDate = d => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const at = (date, h, back = 0) => { const [y, m, d] = date.split("-").map(Number); return new Date(y, m - 1, d - back, h, 0, 0, 0).getTime(); };
  const toHours = ms => Math.round(Math.round(ms / MIN) / 60 * 100) / 100;   // to the minute; 2 decimals give the minutes back exactly
  const clock = ms => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  /** Pure: events → blocks of phone use [{s, e}], merged when less than 5 minutes apart. */
  function useBlocks(events, nowMs) {
    const ev = (events || []).filter(x => x && isFinite(+x.t)).slice().sort((a, b) => a.t - b.t);
    const startKey = ev.some(x => x.k === "unlock") ? "unlock" : "on";
    const raw = []; let cur = null;
    for (const x of ev) {
      if (x.k === startKey) { if (cur == null) cur = +x.t; }
      else if (x.k === "off" || (x.k === "lock" && startKey === "unlock")) { if (cur != null) { raw.push({ s: cur, e: +x.t }); cur = null; } }
    }
    if (cur != null && nowMs > cur) raw.push({ s: cur, e: nowMs });   // in use right now
    const out = [];
    for (const b of raw) { const p = out[out.length - 1]; if (p && b.s - p.e < JOIN_USE) p.e = Math.max(p.e, b.e); else out.push({ s: b.s, e: b.e }); }
    return out;
  }

  /** Pure: the night that ended on `wakeDate`, or null. → {startMs, endMs, asleepMs, awakeMs, hours} */
  function estimate(events, wakeDate, nowMs) {
    const uses = useBlocks(events, nowMs);
    if (uses.length < 2) return null;
    const W0 = at(wakeDate, 18, 1), END_LO = at(wakeDate, 3), END_HI = at(wakeDate, 15);
    // gaps[i] lies between uses[i] and uses[i + 1]: both ends are known phone use, never a guess.
    const gaps = uses.slice(0, -1).map((u, i) => ({ s: Math.max(u.e, W0), e: uses[i + 1].s, i })).map(g => Object.assign(g, { len: g.e - g.s }));
    let main = null;
    for (const g of gaps) if (g.len >= MIN_NIGHT && g.e >= END_LO && g.e <= END_HI && (!main || g.len > main.len)) main = g;
    if (!main) return null;
    let lo = main.i, hi = main.i, asleep = main.len, awake = 0;
    const useLen = i => uses[i].e - uses[i].s;              // the use between gaps[i - 1] and gaps[i] is uses[i]
    // Only a wake-up from 1:00 on is joined: phone use late in the evening after a quiet hour is going to bed, not waking up.
    const WAKE_LO = at(wakeDate, 1);
    const wake = i => useLen(i) <= MAX_WAKE && uses[i].s >= WAKE_LO;
    while (lo > 0 && wake(lo) && gaps[lo - 1].len >= MIN_HALF && gaps[lo - 1].s >= W0) { awake += useLen(lo); lo--; asleep += gaps[lo].len; }
    while (hi < gaps.length - 1 && wake(hi + 1) && gaps[hi + 1].len >= MIN_HALF && gaps[hi + 1].e <= END_HI) { awake += useLen(hi + 1); hi++; asleep += gaps[hi].len; }
    if (asleep > MAX_NIGHT) return null;
    return { startMs: gaps[lo].s, endMs: gaps[hi].e, asleepMs: asleep, awakeMs: awake, hours: toHours(asleep) };
  }

  /** Pure: the day doc after an estimate. Same object back when nothing changes. */
  function applySleep(day, est, now = new Date()) {
    const src = day && day.sleepSrc, mine = !!(src && src.source === SOURCE);
    if (day && day.sleep != null && !mine) return day;                       // typed, or recorded by Health Connect
    if (src && src.source === "manual" && src.cleared) return day;            // they cleared an automatic night
    if (mine && day.sleep === est.hours) return day;
    return Object.assign({}, day, { sleep: est.hours, sleepSrc: { source: SOURCE, at: now.toISOString(), from: est.startMs, to: est.endMs, awakeMin: Math.round(est.awakeMs / MIN) } });
  }
  const isEstimated = day => !!(day && day.sleepSrc && day.sleepSrc.source === SOURCE && day.sleep != null);

  function create({ plugin, getDay, put, storage, now = () => new Date(), onChange } = {}) {
    let granted = null, busy = null, lastAuto = 0, lastError = null, lastTried = null;
    const read = () => { try { return JSON.parse((storage && storage.getItem(KEY)) || "{}") || {}; } catch (e) { return {}; } };
    const settings = () => ({ on: read().on === true });
    const save = s => { try { storage && storage.setItem(KEY, JSON.stringify(s)); } catch (e) {} };
    const emit = () => { try { onChange && onChange(); } catch (e) {} };
    const available = () => !!(plugin && typeof plugin.screenEvents === "function");

    async function probe() { if (!available()) return false; try { granted = !!((await plugin.hasAccess()) || {}).granted; } catch (e) { granted = false; } return granted; }

    async function run() {
      const t = now(), today = localDate(t), res = { mode: "read", changed: 0, today: null };
      if (!(await probe())) return { mode: "skipped", error: "needs-access" };
      let events;
      try { events = ((await plugin.screenEvents({ startMs: at(today, 12, 2), endMs: t.getTime() })) || {}).events || []; lastError = null; }
      catch (e) { lastError = String((e && e.message) || e); return { mode: "read", error: lastError }; }
      lastTried = t.getTime();
      for (const date of [localDate(new Date(at(today, 12, 1))), today]) {
        const est = estimate(events, date, t.getTime()); if (!est) continue;
        const before = getDay(date), after = applySleep(before, est, t);
        if (after !== before) { res.changed++; put("days", date, after, { quiet: true }); }
        if (date === today && isEstimated(after)) res.today = after.sleep;
      }
      return res;
    }
    async function syncNow() {
      if (!available() || !settings().on) return { mode: "skipped", error: available() ? "off" : "no-plugin" };
      if (busy) return busy;
      busy = run().finally(() => { busy = null; emit(); });
      return busy;
    }
    async function autoSync() {
      const t = now().getTime();
      if (t - lastAuto < AUTO_MIN_GAP_MS) return { mode: "skipped", error: "throttled" };
      lastAuto = t; return syncNow();
    }

    /** Switch on: remembers the choice, and opens the system page when access is not there yet. → {on, granted} */
    async function turnOn() {
      if (!available()) return { on: false, granted: false };
      save({ on: true });
      if (!(await probe())) { try { await plugin.openAccess(); } catch (e) {} }
      emit(); return { on: true, granted: !!granted };
    }
    function turnOff() { save({ on: false }); emit(); }

    const p = html => `<p class="muted hcb-note ps-note" style="font-size:.82rem;margin:4px 0 0">${html}</p>`;
    const link = (act, text) => `<button class="unitbtn" style="text-transform:none" data-act="${act}">${text}</button>`;

    /** One muted line under "Hours slept last night". */
    function note(day) {
      if (!available()) return "";
      const on = settings().on;
      if (isEstimated(day)) { const s = day.sleepSrc; return p(`Estimated from phone use: ${clock(s.from)} to ${clock(s.to)}${s.awakeMin ? `, minus ${s.awakeMin} min on the phone` : ""}. Type over it to change it.`); }
      if (day && day.sleep != null) return "";
      if (!on) return p(link("pson", "Estimate this from when I use my phone"));
      if (granted === false) return p(`Estimate is on, but Mizan is not allowed yet. ${link("psaccess", "Open the settings page")} and allow Mizan under Usage data access.`);
      if (lastError) return p(`Could not read phone use: ${lastError}`);
      if (lastTried) return p(`No clear night found from phone use yet (it needs 3 hours or more without the phone). ${link("pssync", "Check again")}`);
      return "";
    }

    /** Settings › Health Connect. */
    function guideHTML() {
      if (!available()) return "";
      const on = settings().on;
      return `<details><summary>Sleep estimated from phone use</summary>
        <div class="set-row" style="margin:6px 0"><span><span>Estimate my sleep</span><small>${on ? (granted === false ? "On, waiting for usage access" : "On") : "Off"}</small></span><button class="switch" role="switch" aria-checked="${on}" data-act="${on ? "psoff" : "pson"}" aria-label="Estimate sleep from phone use"></button></div>
        ${on && granted === false ? `<div class="row"><button class="btn small" data-act="psaccess">Allow usage access</button></div>` : ""}
        <ul class="muted" style="font-size:.85rem;padding-left:18px;margin:6px 0;display:flex;flex-direction:column;gap:4px">
          <li>Your night is the longest stretch (3 hours or more) in which the phone was not unlocked, from the last use at night to the first pickup in the morning.</li>
          <li>If you wake up in the night (after 1 AM) and use the phone for up to 45 minutes, both halves count as one night and the minutes on the phone are taken off. Awake without touching the phone still counts as sleep.</li>
          <li>Mizan reads only the times the screen went on and off and the phone was unlocked. It is worked out on this phone and only the hours are saved.</li>
          <li>Hours you type always win, and a night recorded by a watch through Samsung Health replaces the estimate.</li>
        </ul>
      </details>`;
    }

    return { available, settings, probe, turnOn, turnOff, syncNow, autoSync, note, guideHTML, granted: () => granted };
  }

  return { KEY, SOURCE, useBlocks, estimate, applySleep, isEstimated, create };
})();
if (typeof module !== "undefined" && module.exports) module.exports = PhoneSleep;
