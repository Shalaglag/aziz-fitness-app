/* WaterH bottle, read directly over Bluetooth LE (Aziz, Dec 8 2026: "instead of it going to Fitbit and then going
 * to Mizan, going directly to Mizan").
 *
 * The bottle pushes every sip as a notification on service 0xFFE0 / characteristic 0xFFE4, with no pairing code,
 * and replays its saved sips when an app subscribes. The layout below is not a published spec: it was worked out by
 * the author of github.com/warrenjb/hydration-viewer on their own bottle and is re-implemented here from that
 * description. So everything is parsed defensively, and the card keeps the last raw packets on show ("What the
 * bottle sent") so a different bottle model can be fixed from one screenshot.
 *
 *   record (13 bytes) = YY MM DD hh mm ss ?? ml t t t t t      (YY = year - 2000, ml = one byte, the rest unknown)
 *   packet            = [len][type] + n records  (len = packet length - 1; the history replay)
 *                     | [6-byte header] + n records              (live sips, some batches)
 *
 * OFF unless three things are true:
 *   1. the feature is offered to this account (features.bottle from the Mizan service, setFlag()),
 *   2. the person tapped "Connect the bottle" on this phone (device-local, Bluetooth is per phone),
 *   3. they allowed Android's "Nearby devices" permission.
 * Until then html() is "" (no card), nothing is scanned or asked.
 *
 * Native side: android/WaterBottlePlugin.kt (plugin "WaterBottle": status, requestAccess, start({address}),
 * read({after, session}), stop; events "packet" and "state"). Parsing lives here so it is testable and fixable
 * without touching Kotlin.
 *
 * Writes the same day field as the other bottle feeds, so every reader of `waterh.ml` keeps working:
 *   days/{date}.waterh = {ml, at, source: "bottle-ble", records: {"ble:<date>T<time>": {ml, s, e, o, m}}}
 * A sip is counted once by its own timestamp, however often the bottle replays it. While this is on, the Fitbit and
 * Health Connect water feeds yield (the shell passes owns()), and a day another feed already filled with more water
 * than the bottle replayed is left alone. `water` (manual taps) and Drinks are never touched.
 *
 * Device-local state, localStorage "mizan-bottle": {uid, on, address, name, seq, session, lastPacketAt, lastSipAt, log}.
 */
const BottleBle = (() => {
  const KEY = "mizan-bottle", FLAG_KEY = "mizan-bottle-flag", SOURCE = "bottle-ble", ORIGIN = "waterh-bottle";
  const REC = 13, FLAG_CHECK_MS = 24 * 3600 * 1000, MAX_AGE_DAYS = 45, LOG_MAX = 12, JOIN_MS = 3000, JOIN_MAX = 400;

  const z = n => String(n).padStart(2, "0");
  const ymd = d => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const readJson = (storage, k) => { try { const j = storage && storage.getItem(k); return j ? JSON.parse(j) : {}; } catch (e) { return {}; } };
  const writeJson = (storage, k, v) => { try { storage && storage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  function hexToBytes(hex) {
    const h = String(hex || "").replace(/[^0-9a-f]/gi, "");
    const out = [];
    for (let i = 0; i + 1 < h.length; i += 2) out.push(parseInt(h.substr(i, 2), 16));
    return out;
  }
  const bytesToHex = b => b.map(x => (x < 16 ? "0" : "") + x.toString(16)).join(" ").toUpperCase();

  // One 13-byte record, or null when the bytes cannot be a real date, time and sip.
  function parseRecord(b, off) {
    if (off + REC > b.length) return null;
    const yy = b[off], mo = b[off + 1], d = b[off + 2], h = b[off + 3], mi = b[off + 4], s = b[off + 5], ml = b[off + 7];
    if (yy < 20 || yy > 99 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59 || ml < 1) return null;
    const dt = new Date(2000 + yy, mo - 1, d, h, mi, s);
    if (dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null; // 31 February and friends
    return { date: `${2000 + yy}-${z(mo)}-${z(d)}`, time: `${z(h)}:${z(mi)}:${z(s)}`, ms: dt.getTime(), ml, extra: b[off + 6] };
  }

  // A whole notification. Tries the known header sizes and takes the first one under which EVERY record is valid.
  function parsePacket(bytes) {
    const b = Array.isArray(bytes) ? bytes : hexToBytes(bytes);
    const heads = [];
    if (b.length && b[0] === b.length - 1) heads.push(2);
    heads.push(6, 2, 0);
    for (const h of heads) {
      const rest = b.length - h;
      if (rest <= 0 || rest % REC) continue;
      const recs = [];
      for (let i = 0; i < rest / REC; i++) { const r = parseRecord(b, h + i * REC); if (!r) { recs.length = 0; break; } recs.push(r); }
      if (recs.length) return { ok: true, header: h, records: recs };
    }
    return { ok: false, header: null, records: [] };
  }

  /* Sips → day docs. HC is HealthConnectSync (the shared per-record store for `waterh`). Returns
   * {imported, days, todayMl, skipped}. Pure apart from getDay/put. */
  function ingest(records, { HC, getDay, put, now = new Date() } = {}) {
    const today = ymd(now);
    const oldest = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - MAX_AGE_DAYS));
    const latest = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    const byDay = {};
    let skipped = 0;
    for (const r of records || []) {
      if (!r || r.date < oldest || r.date > latest) { skipped++; continue; }  // a bottle with a wrong clock
      (byDay[r.date] = byDay[r.date] || {})[`ble:${r.date}T${r.time}`] = r;
    }
    let imported = 0, days = 0;
    for (const d of Object.keys(byDay).sort()) {
      const before = getDay(d) || {};
      const had = HC.currentRecords(before, SOURCE);
      const ids = Object.keys(byDay[d]);
      const other = before.waterh && before.waterh.source !== SOURCE ? Number(before.waterh.ml) || 0 : 0;
      if (other) {
        // Fitbit, Health Connect or a pasted figure already holds this day: take over only when the bottle knows at least as much.
        const sum = ids.reduce((a, k) => a + byDay[d][k].ml, 0);
        if (sum < other) { skipped += ids.length; continue; }
      }
      const day = HC.applyRecords(before, ids.map(id => ({ id, startMs: byDay[d][id].ms, endMs: byDay[d][id].ms, ml: byDay[d][id].ml, origin: ORIGIN, lastModifiedMs: 0 })), { now, source: SOURCE });
      if (day === before) continue;
      imported += ids.filter(id => !had[id]).length; days++;
      put("days", d, day, { quiet: true });
    }
    const t = HC.currentRecords(getDay(today) || {}, SOURCE);
    return { imported, days, skipped, todayMl: Object.keys(t).reduce((a, k) => a + t[k].ml, 0) };
  }

  const STATE_TEXT = {
    idle: "Not looking for the bottle right now", scanning: "Looking for the bottle…", connecting: "Bottle found, connecting…", connected: "Connected, setting up…",
    listening: "Bottle connected", lost: "Bottle out of reach. Mizan will look again.", "not-found": "Bottle not found nearby. Wake it (pick it up or open the lid) and keep it close.",
    "bt-off": "Bluetooth is off. Switch Bluetooth on.", "no-permission": "Mizan is not allowed to use Bluetooth. Tap Allow.",
    "unknown-bottle": "This bottle speaks a different way than expected. Send a screenshot of the box below.", error: "Bluetooth problem"
  };

  function create(o = {}) {
    const { plugin = null, storage, HC, getDay, put } = o;
    const uid = () => (o.uid && o.uid()) || null;
    const now = () => (o.now ? o.now() : new Date());
    const emit = () => { try { o.onChange && o.onChange(); } catch (e) {} };
    const state = () => { const s = readJson(storage, KEY); return s.uid && s.uid !== uid() ? {} : s; };
    const save = patch => { const s = Object.assign(state(), patch, { uid: uid() }); writeJson(storage, KEY, s); return s; };
    let native = { state: "idle", detail: "" }, busy = Promise.resolve(), pending = { bytes: [], at: 0 }, listening = false;

    // -- the per-account switch from the Mizan service
    const flag = () => { const f = readJson(storage, FLAG_KEY); const u = uid(); return !!(u && f.uid === u && f.on); };
    const flagStale = () => { const f = readJson(storage, FLAG_KEY); return !f.at || f.uid !== uid() || now().getTime() - f.at > FLAG_CHECK_MS; };
    function setFlag(on) {
      const u = uid(); if (!u) return;
      const was = flag(); writeJson(storage, FLAG_KEY, { uid: u, on: !!on, at: now().getTime() });
      if (was && !on && state().on) stopNative();   // rollback from the service: stop listening at once, logged water stays
    }
    const offered = () => !!plugin && flag();
    const enabled = () => offered() && state().on === true;
    const owns = () => enabled();   // the other water feeds yield while this is on

    function stopNative() { try { const p = plugin && plugin.stop && plugin.stop(); if (p && p.catch) p.catch(() => {}); } catch (e) {} native = { state: "idle", detail: "" }; }

    function note(n) {
      if (!n || !n.state) return;
      native = { state: n.state, detail: n.detail || "" };
      if (n.address && (n.state === "listening" || n.state === "connected")) save({ address: n.address, name: n.name || state().name || "WaterH" });
    }

    // Reads what the native side buffered since the last read and files it. One at a time.
    function drain() {
      busy = busy.then(async () => {
        if (!enabled()) return { skipped: true };
        const st = state();
        let r;
        try { r = await plugin.read({ after: st.seq || 0, session: st.session || 0 }); } catch (e) { return { error: String(e && e.message || e) }; }
        note(r);
        const packets = (r && r.packets) || [];
        if (!packets.length) { if (r && r.session && r.session !== st.session) save({ session: r.session, seq: 0 }); return { imported: 0 }; }
        const log = (st.log || []).slice(), sips = [];
        let seq = st.seq || 0;
        for (const p of packets) {
          seq = Math.max(seq, p.seq || 0);
          let bytes = hexToBytes(p.hex), res = parsePacket(bytes);
          if (!res.ok) { // a batch split over several notifications: try it glued to what came just before
            const joined = (p.at || 0) - pending.at <= JOIN_MS ? pending.bytes.concat(bytes) : bytes;
            const again = joined.length > bytes.length ? parsePacket(joined) : res;
            if (again.ok) { res = again; pending = { bytes: [], at: 0 }; }
            else pending = { bytes: joined.slice(-JOIN_MAX), at: p.at || 0 };
          } else pending = { bytes: [], at: 0 };
          sips.push(...res.records);
          log.push({ at: p.at || now().getTime(), hex: bytesToHex(bytes), sips: res.records.map(x => `${x.date.slice(5)} ${x.time.slice(0, 5)} ${x.ml} ml${x.extra ? ` (+${x.extra})` : ""}`) });
        }
        const out = ingest(sips, { HC, getDay, put, now: now() });
        const last = sips.reduce((a, x) => Math.max(a, x.ms), 0);
        save({ seq: r.session && r.session !== st.session ? seq : Math.max(seq, st.seq || 0), session: r.session || st.session || 0, log: log.slice(-LOG_MAX), lastPacketAt: now().getTime(),
          lastSipAt: Math.max(last, st.lastSipAt || 0) || undefined });
        emit();
        if (out.imported) { try { o.onSips && o.onSips(out); } catch (e) {} }
        return out;
      }).catch(() => ({ error: "read" }));
      return busy;
    }

    function listen() {
      if (listening || !plugin || !plugin.addListener) return;
      listening = true;
      try {
        plugin.addListener("packet", () => { drain(); });
        plugin.addListener("state", s => { note(s); emit(); });
      } catch (e) {}
    }

    // Starts (or keeps) the native connection. Safe to call on every open / resume.
    async function start() {
      if (!enabled()) return { skipped: true };
      listen();
      try { note(await plugin.start({ address: state().address || "" })); } catch (e) { native = { state: "error", detail: String(e && e.message || e) }; }
      emit();
      return drain();
    }

    async function enable() {
      if (!offered()) return { error: "Not available on this account." };
      let r;
      try { r = await plugin.requestAccess(); } catch (e) { return { error: "Bluetooth is not available on this phone." }; }
      if (!r || !r.granted) return { error: "Mizan needs the Nearby devices permission to reach the bottle. Allow it in Android Settings › Apps › Mizan › Permissions." };
      save({ on: true, seq: 0, session: 0 });
      return start();
    }

    function disable() { stopNative(); save({ on: false, address: "", name: "", seq: 0, session: 0 }); emit(); }
    const resume = () => (enabled() ? start() : Promise.resolve({ skipped: true }));
    // A different account on this phone: stop the previous one's connection.
    function accountChanged() { const s = readJson(storage, KEY); if (s.uid && s.uid !== uid() && s.on) { stopNative(); writeJson(storage, KEY, {}); } }

    function status() { const st = state(); return { offered: offered(), enabled: enabled(), state: enabled() ? native.state : "off", detail: native.detail, name: st.name || "", lastSipAt: st.lastSipAt || null, lastPacketAt: st.lastPacketAt || null }; }

    const clock = ms => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    function html(day) {
      if (!offered()) return "";
      const st = state();
      if (!enabled()) return `<div class="gh-block" style="margin:6px 0 2px"><p class="muted hc-line" style="font-size:.85rem;margin:4px 0"><span class="hc-dot"></span>WaterH bottle over Bluetooth: off</p>
        <p class="muted" style="font-size:.85rem;margin:4px 0">Mizan can listen to the bottle itself, with no Fitbit in between. Keep the bottle near the phone. Sips arrive while Mizan is open, and the bottle hands over the ones it saved when Mizan connects.</p>
        <div class="row"><button class="btn small" data-act="bottleon">Connect the bottle</button></div></div>`;
      const recs = HC.currentRecords(day || {}, SOURCE), n = Object.keys(recs).length, ml = Object.keys(recs).reduce((a, k) => a + recs[k].ml, 0);
      const s = native.state, dot = s === "listening" ? "ok" : s === "scanning" || s === "connecting" || s === "connected" || s === "idle" || s === "lost" ? "warn" : "bad";
      const head = `${esc(STATE_TEXT[s] || STATE_TEXT.error)}${s === "error" && native.detail ? `: ${esc(native.detail)}` : ""}${s === "listening" ? (n ? ` · ${n} sip${n === 1 ? "" : "s"} today (${(ml / 1000).toFixed(2)} L)` : " · no sips today yet") : ""}`;
      const log = (st.log || []).slice().reverse();
      const box = `<details><summary>What the bottle sent</summary><div style="font-family:var(--mono);font-size:.72rem;word-break:break-all;display:flex;flex-direction:column;gap:6px;margin:6px 0">
        ${s === "unknown-bottle" && native.detail ? `<div>Services: ${esc(native.detail)}</div>` : ""}
        ${log.length ? log.map(p => `<div>${clock(p.at)} · ${esc(p.hex)}<br>${p.sips.length ? "= " + esc(p.sips.join(", ")) : "= not understood"}</div>`).join("") : `<div class="muted">Nothing yet. Take a sip with Mizan open.</div>`}
        </div><p class="muted" style="font-size:.8rem">If the amounts here do not match the WaterH app, send a screenshot of this box.</p></details>`;
      return `<div class="gh-block" style="margin:6px 0 2px"><p class="muted hc-line" style="font-size:.85rem;margin:4px 0"><span class="hc-dot hc-${dot}"></span>${head}</p>
        ${st.lastSipAt ? `<p class="muted" style="font-size:.85rem;margin:4px 0">Last sip ${ymd(new Date(st.lastSipAt)) === ymd(now()) ? "" : new Date(st.lastSipAt).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + " "}${clock(st.lastSipAt)}</p>` : ""}
        <div class="row"><button class="btn small" data-act="bottlesync">Look for the bottle</button><button class="btn ghost small" data-act="bottleoff">Turn off</button></div>${box}</div>`;
    }

    return { offered, enabled, owns, flag, flagStale, setFlag, enable, disable, start, resume, drain, accountChanged, status, html };
  }

  return { KEY, FLAG_KEY, SOURCE, hexToBytes, bytesToHex, parseRecord, parsePacket, ingest, create };
})();
if (typeof module !== "undefined" && module.exports) module.exports = BottleBle;
