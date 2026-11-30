/* SyncStatus: the "Sync & backup" sheet (Aziz, Nov 30 2026, polish item F1).
 * Reads what the app already keeps (the shell outbox from modules/pending-writes, the workout logger's
 * finished-workout journal and save queue, prefs/main.lastBackup) and says, in plain words, what is saved on
 * this phone, what the cloud has confirmed, what failed and when the last backup was made. It never writes data
 * itself; Retry calls back into the outbox and the logger.
 *
 *   const t = SyncStatus.tracker({ storage: localStorage });   // remembers the last cloud confirmation
 *   t.confirmed();  t.lastConfirmed();
 *   const s = SyncStatus.summarize({ mode, email, online, outbox, logger, lastConfirmed, backup, now });
 *   el.innerHTML = SyncStatus.sheetHTML(s);
 *   SyncStatus.retryMessage(before, after, { timedOut })
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SyncStatus = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const KEY = "aziz-cut-lastConfirmed";
  const LABELS = {
    days: "Food and day log", weights: "Weigh-ins", workouts: "Workout days", prefs: "Settings", meals: "Saved meals",
    barcodes: "Foods and barcodes", cardio: "Cardio", markers: "Health markers", runs: "Runs", chats: "Coach chats",
    recipes: "Recipes", menus: "Menus", lb_workouts: "Workouts", lb_templates: "Workout templates",
    lb_exercises: "Exercises", lb_measures: "Measurements", lb_meta: "Workout settings"
  };
  const ERRORS = [
    [/unavailable|offline|network|failed to fetch|timeout|deadline/i, "no connection to the server"],
    [/permission|unauthenticated|auth/i, "the account refused it (signed out?)"],
    [/resource-exhausted|quota/i, "the free daily limit was reached"],
    [/invalid|too large|maximum/i, "the server rejected the data"]
  ];
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function plainError(e) {
    const s = String(e || "").trim();
    if (!s) return "";
    for (const [re, txt] of ERRORS) if (re.test(s)) return txt;
    return s.length > 80 ? s.slice(0, 77) + "…" : s;
  }
  function ago(ms, now) {
    if (!ms) return null;
    const s = Math.max(0, Math.round((now - ms) / 1000));
    if (s < 45) return "just now";
    const m = Math.round(s / 60); if (m < 60) return m + " min ago";
    const h = Math.round(m / 60); if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
    const d = Math.round(h / 24); return d + (d === 1 ? " day ago" : " days ago");
  }
  const label = col => LABELS[col] || col;

  /* Remembers when the cloud last confirmed anything (a write acknowledged, or a server snapshot). Stored at
   * most every `every` ms so snapshot bursts don't hammer localStorage. */
  function tracker(opts) {
    const storage = (opts && opts.storage) || null, now = (opts && opts.now) || Date.now, every = (opts && opts.every) || 15000;
    let last = 0, stored = 0;
    try { last = +(storage && storage.getItem(KEY)) || 0; stored = last; } catch (e) { }
    return {
      confirmed(at) {
        last = Math.max(last, at || now());
        if (last - stored >= every || !stored) { stored = last; try { storage && storage.setItem(KEY, String(last)); } catch (e) { } }
        return last;
      },
      lastConfirmed: () => last
    };
  }

  /* outbox: list of PendingWrites entries {col,id,op,at,err?}. logger: { journal:[{id,name,end}], failed:[{path,err,at}],
   * inflight:n }. backup: DataIO.backupStatus(prefs.main) → {lastBackup, ageDays, due, label}. */
  function summarize(o) {
    o = o || {};
    const now = o.now || Date.now();
    const out = (o.outbox || []).filter(w => w && w.col);
    const lg = o.logger || {};
    const journal = (lg.journal || []).filter(w => w && w.id);
    const lgFailed = (lg.failed || []).filter(f => f && f.path);
    const items = [];
    out.forEach(w => items.push({ what: label(w.col), id: w.id, op: w.op, at: w.at || 0, err: w.err || "" }));
    const journalIds = new Set(journal.map(w => w.id));
    journal.forEach(w => {
      const f = lgFailed.find(x => x.path === "workouts/" + w.id);
      items.push({ what: "Finished workout", id: w.name || w.id, op: "set", at: w.end || 0, err: f ? f.err : "" });
    });
    lgFailed.forEach(f => {
      const [kind, id] = String(f.path).split("/");
      if (kind === "workouts" && journalIds.has(id)) return;
      items.push({ what: label("lb_" + kind), id, op: "set", at: f.at || 0, err: f.err || "save failed" });
    });
    const failed = items.filter(i => i.err), waiting = items.filter(i => !i.err);
    const groups = {};
    items.forEach(i => { groups[i.what] = (groups[i.what] || 0) + 1; });
    const sending = (lg.inflight || 0);
    const local = o.mode !== "sync";
    let state, headline;
    if (local) { state = "local"; headline = "Saved on this phone only"; }
    else if (failed.length) { state = "failed"; headline = failed.length + (failed.length === 1 ? " change couldn't reach" : " changes couldn't reach") + " the cloud"; }
    else if (items.length && o.online === false) { state = "offline"; headline = "Offline · " + items.length + " saved on this phone, waiting"; }
    else if (items.length || sending) { state = "sending"; headline = "Sending " + (items.length || sending) + " to the cloud…"; }
    else { state = "ok"; headline = "Everything is confirmed in the cloud"; }
    const lc = o.lastConfirmed || 0;
    return {
      state, headline, local, email: o.email || "", online: o.online !== false,
      lastConfirmed: lc, lastConfirmedText: local ? null : (lc ? ago(lc, now) : "not yet on this phone"),
      waiting: waiting.length, failed: failed.length, total: items.length, sending,
      groups: Object.keys(groups).map(k => ({ what: k, n: groups[k] })).sort((a, b) => b.n - a.n),
      failedItems: failed.sort((a, b) => b.at - a.at).slice(0, 6).map(i => Object.assign({}, i, { why: plainError(i.err) })),
      backup: o.backup || { lastBackup: null, ageDays: null, due: true, label: "No backup yet" },
      canRetry: !local && (items.length > 0 || sending > 0)
    };
  }

  function sheetHTML(s, opts) {
    opts = opts || {};
    const pill = { ok: "good", sending: "info", offline: "warn", failed: "bad", local: "info" }[s.state];
    const row = (k, v, sub) => `<div class="ss-row"><div><div class="ss-k">${k}</div>${sub ? `<div class="ss-sub">${sub}</div>` : ""}</div><div class="ss-v">${v}</div></div>`;
    const cloud = s.local
      ? row("Cloud", "Off", opts.canSignIn ? "Not signed in. Sign in to keep a copy in your account." : "Not signed in. Nothing leaves this phone.")
      : row("Cloud", s.online ? "Online" : "Offline", (s.email ? "Signed in as " + esc(s.email) + ". " : "") + "Last confirmed by the cloud: <b>" + esc(s.lastConfirmedText) + "</b>");
    const phone = row("Saved on this phone, not yet confirmed", String(s.waiting + s.failed),
      s.total ? s.groups.map(g => esc(g.what) + " " + g.n).join(" · ") : (s.local ? "Everything you log is kept on this phone." : "Nothing waiting."));
    const failed = s.failed
      ? `<div class="ss-fail"><div class="ss-k">Failed last try</div>${s.failedItems.map(i => `<div class="ss-sub">${esc(i.what)} · ${esc(i.id)}${i.op === "delete" ? " (delete)" : ""}: ${esc(i.why)}</div>`).join("")}${s.failed > s.failedItems.length ? `<div class="ss-sub">and ${s.failed - s.failedItems.length} more</div>` : ""}<div class="ss-sub">These are still kept on this phone and are sent again automatically.</div></div>`
      : row("Failed", "0", "No failed saves.");
    const b = s.backup || {};
    const backup = row("Last backup file", esc(b.label || (b.lastBackup ? "" : "None")), b.lastBackup ? "Made " + esc(String(b.lastBackup).slice(0, 10)) + ". A backup is a file you keep yourself, separate from the cloud." : "A backup is a file you keep yourself, separate from the cloud.");
    return `<div class="ss-head"><span class="pill ${pill}">${esc(s.headline)}</span></div>
      <div class="ss-list">${cloud}${phone}${failed}${backup}</div>
      <div class="row ss-actions">
        ${s.canRetry ? `<button class="btn small" data-act="syncretry"${opts.busy ? " disabled" : ""}>${opts.busy ? "Retrying…" : "Retry now"}</button>` : ""}
        ${s.local && opts.canSignIn ? `<button class="btn small" data-act="cloudsignin">Sign in or create account</button>` : ""}
        <button class="btn ${s.canRetry ? "ghost " : ""}small" data-act="backup">Download backup</button>
      </div>
      ${opts.result ? `<p class="ss-result" role="status">${esc(opts.result)}</p>` : ""}`;
  }

  /* before/after: summaries around a retry. */
  function retryMessage(before, after, o) {
    o = o || {};
    if (after.local) return "Not signed in, so there is nothing to send.";
    const sent = Math.max(0, before.total - after.total);
    if (!after.total && !after.sending) return before.total ? "Done: all " + before.total + (before.total === 1 ? " change is" : " changes are") + " confirmed in the cloud." : "Everything was already confirmed in the cloud.";
    const why = after.failedItems[0] ? after.failedItems[0].why : (after.online === false || o.timedOut ? "no connection yet" : "still sending");
    return (sent ? sent + " confirmed, " : "") + after.total + " still saved on this phone only (" + why + "). They will be sent automatically when the connection is back.";
  }

  const css = `.ss-head{margin:2px 0 10px}.ss-list{display:flex;flex-direction:column;gap:2px}
.ss-row{display:flex;justify-content:space-between;gap:12px;padding:10px 2px;border-bottom:1px solid var(--line)}
.ss-k{font-weight:600}.ss-sub{color:var(--muted);font-size:.86rem;margin-top:2px;overflow-wrap:anywhere}.ss-v{font-weight:600;white-space:nowrap;text-align:right}
.ss-fail{padding:10px 2px;border-bottom:1px solid var(--line)}.ss-fail .ss-k{color:var(--bad)}
.ss-actions{margin-top:14px;flex-wrap:wrap}.ss-result{margin:10px 2px 0;font-size:.9rem}`;

  return { tracker, summarize, sheetHTML, retryMessage, plainError, ago, label, css, KEY };
});
