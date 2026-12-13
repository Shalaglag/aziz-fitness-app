/* Weekly backup to Google Drive (DriveBackup): opt-in, per phone.
 *
 * Once switched on (Settings › Data and backup), Mizan saves the same backup file as "Save backup" into a
 * "Mizan backups" folder in the person's own Google Drive whenever the last Drive backup is 7 or more days old
 * (checked when Mizan opens or goes to the background). The newest 4 are kept. Drive access is drive.file only:
 * Mizan sees only files it made. Native side: DriveBackupPlugin (Android). Without it the card says so.
 *
 * Settings: localStorage "mizan-drive-backup" = {on, last (ISO), lastError, count}.
 * API: settings(), save(s), due(s, now), fileName(now), run({force}), html(), handle(el), init(ctx), _setPlugin(f).
 * ctx: {backupText() -> Promise<string>, ready() -> bool, stamp() (sets prefs lastBackup), toast, render}.
 */
const DriveBackup = (() => {
  const KEY = "mizan-drive-backup", EVERY_DAYS = 7, KEEP = 4;
  let ctx = null, fake, busy = false;
  const plugin = () => fake !== undefined ? fake : (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.DriveBackup) || null;
  const store = () => { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; } };
  const z = n => String(n).padStart(2, "0");
  const iso = d => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function settings() {
    let o = {}; try { o = JSON.parse((store() && store().getItem(KEY)) || "{}") || {}; } catch (e) {}
    return { on: o.on === true, last: typeof o.last === "string" ? o.last : null, lastError: typeof o.lastError === "string" ? o.lastError : "", count: +o.count || 0 };
  }
  function save(s) { try { store() && store().setItem(KEY, JSON.stringify(s)); } catch (e) {} return s; }
  function due(s, now = new Date()) { if (!s.on) return false; const t = s.last ? new Date(s.last).getTime() : NaN; return !Number.isFinite(t) || now.getTime() - t >= EVERY_DAYS * 86400000; }
  const fileName = (now = new Date()) => "Mizan backup " + iso(now) + ".json";
  function ageText(s, now = new Date()) {
    if (!s.last) return "No Drive backup yet";
    const d = Math.floor((now.getTime() - new Date(s.last).getTime()) / 86400000);
    return d <= 0 ? "Saved to Drive today" : d === 1 ? "Saved to Drive yesterday" : "Saved to Drive " + d + " days ago";
  }

  /** Saves one backup when due (or forced). Never shows Google's sheet; turning on does that. */
  async function run({ force } = {}) {
    const p = plugin(), s = settings();
    if (!p || !ctx || busy || !s.on || (!force && !due(s))) return false;
    if (ctx.ready && !ctx.ready()) return false;
    busy = true;
    try {
      const text = await ctx.backupText();
      const r = await p.upload({ name: fileName(), text, keep: KEEP });
      save(Object.assign(settings(), { last: new Date().toISOString(), lastError: "", count: s.count + 1 }));
      if (ctx.stamp) ctx.stamp();
      if (force && ctx.toast) ctx.toast("Backup saved to Google Drive (" + r.name + ").");
      return true;
    } catch (e) {
      const msg = e && e.code === "needs-consent" ? "Google Drive access was removed. Switch Drive backup off and on to allow it again." : "Drive backup failed: " + ((e && e.message) || e);
      save(Object.assign(settings(), { lastError: msg.slice(0, 200) }));
      if (force && ctx.toast) ctx.toast(msg);
      return false;
    } finally { busy = false; ctx && ctx.render && ctx.render(); }
  }

  async function turnOn() {
    const p = plugin(); if (!p) return false;
    try {
      const r = await p.authorize({ interactive: true });
      if (!r || !r.granted) { ctx && ctx.toast && ctx.toast("Google Drive was not allowed, so Drive backup stays off."); return false; }
    } catch (e) { ctx && ctx.toast && ctx.toast("Could not reach Google: " + ((e && e.message) || e)); return false; }
    save(Object.assign(settings(), { on: true, lastError: "" }));
    return run({ force: true });
  }
  async function turnOff() {
    save(Object.assign(settings(), { on: false }));
    const p = plugin(); if (p && p.revoke) { try { await p.revoke(); } catch (e) {} }
  }

  function html() {
    const s = settings();
    const row = (t, sub, ctl) => `<div class="set-row"><span><span>${t}</span>${sub ? `<small>${sub}</small>` : ""}</span>${ctl}</div>`;
    const intro = "Every week, the same file as Save backup goes into a “Mizan backups” folder in your Google Drive. The newest 4 are kept. Mizan can only see the files it made there.";
    if (!plugin()) return `<div class="card" id="dbCard"><h3>Google Drive backup</h3><p class="muted" style="font-size:.9rem">${intro} Works in the Mizan Android app.</p></div>`;
    const sw = `<button class="switch" role="switch" aria-checked="${s.on}" data-gdb="toggle" aria-label="Google Drive backup"></button>`;
    return `<div class="card" id="dbCard"><h3>Google Drive backup</h3><div class="set-list">
      ${row("Back up weekly to Drive", s.on ? esc(ageText(s)) : "Off. " + intro, sw)}
    </div>${s.on ? `${s.lastError ? `<p class="note" style="font-size:.85rem">${esc(s.lastError)}</p>` : ""}<div class="row"><button class="btn small" data-gdb="now" ${busy ? "disabled" : ""}>${busy ? "Saving…" : "Back up to Drive now"}</button></div>` : ""}</div>`;
  }

  async function handle(el) {
    const a = el.dataset.gdb, s = settings();
    if (a === "toggle") { if (s.on) await turnOff(); else await turnOn(); }
    else if (a === "now") await run({ force: true });
    ctx && ctx.render && ctx.render();
  }

  function init(c) {
    ctx = c;
    if (typeof document === "undefined") return;
    document.addEventListener("click", e => { const el = e.target.closest && e.target.closest("[data-gdb]"); if (el) handle(el); });
    setTimeout(() => { run(); }, 8000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") run(); });
  }

  return { KEY, EVERY_DAYS, KEEP, settings, save, due, fileName, ageText, run, html, handle, init, _setPlugin: f => { fake = f; }, _setCtx: c => { ctx = c; } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = DriveBackup;
