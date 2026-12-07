/* The ChatGPT link: how the Mizan plugin proves it speaks for the owner, without a password or key in any chat.
 *
 *  1. In Mizan (signed in), Settings → Connect ChatGPT calls POST /v1/link/start with the owner's Firebase
 *     sign-in. The service keeps the account's refresh token (so it can act as that account later) and answers
 *     with a one-time code: 8 characters, good for 10 minutes and 5 tries.
 *  2. The owner tells ChatGPT the code. The plugin calls POST /v1/link/claim {code} and gets a long random
 *     link token back, once. Only its SHA-256 hash is kept here.
 *  3. Every plugin call sends that token. The service swaps the stored refresh token for a short-lived Firebase
 *     ID token and talks to Firestore as the owner, so firestore.rules still decide what can be read or written.
 *  4. Disconnect in Mizan (POST /v1/link/revoke) forgets everything; the plugin's token stops working at once.
 *
 * State is one record in the Durable Object. These functions are pure (state in, state out) for tests.
 */
import { err } from "./core.js";

export const LINK = { codeMs: 10 * 60e3, codeTries: 5, perMinute: 40, perDay: 600, claimPerHour: 20 };
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L

export function newCode(random) {
  const b = new Uint8Array(8); (random || (a => crypto.getRandomValues(a)))(b);
  const s = [...b].map(x => ALPHABET[x % ALPHABET.length]).join("");
  return s.slice(0, 4) + "-" + s.slice(4);
}
export function newToken(random) {
  const b = new Uint8Array(32); (random || (a => crypto.getRandomValues(a)))(b);
  return "mzl_" + [...b].map(x => x.toString(16).padStart(2, "0")).join("");
}
export const normCode = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
export async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, "0")).join("");
}
const same = (a, b) => { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

// Owner started (or restarted) pairing from the app. An existing plugin token keeps working until a new one is claimed.
export function linkStart(state, { uid, email, refreshToken, codeHash, now }) {
  if (!uid || !refreshToken || typeof refreshToken !== "string" || refreshToken.length < 20 || refreshToken.length > 4096) throw err("bad_request", 400);
  const keep = state && state.uid === uid ? state : null;
  return { uid, email: email || null, refreshToken, startedAt: now, code: { hash: codeHash, exp: now + LINK.codeMs, tries: 0 },
    tokenHash: keep ? keep.tokenHash || null : null, linkedAt: keep ? keep.linkedAt || null : null, lastUsed: keep ? keep.lastUsed || null : null, calls: keep ? keep.calls || 0 : 0 };
}
// The plugin hands in the code. -> {ok, state, error?}. Wrong codes burn tries; the code works once.
export function linkClaim(state, { codeHash, tokenHash, now }) {
  const s = state ? Object.assign({}, state) : null;
  // guessing limit that holds even when no code is waiting
  const g = s && s.guess && now - s.guess.t < 3600e3 ? s.guess : { t: now, n: 0 };
  if (g.n >= LINK.claimPerHour) return { ok: false, error: "too_many_tries", status: 429, state: s };
  if (!s || !s.code) return { ok: false, error: "no_code", status: 400, state: s ? Object.assign(s, { guess: { t: g.t, n: g.n + 1 } }) : s };
  if (now > s.code.exp) { s.code = null; return { ok: false, error: "code_expired", status: 400, state: s }; }
  if (!same(s.code.hash, codeHash)) {
    const tries = s.code.tries + 1;
    s.code = tries >= LINK.codeTries ? null : Object.assign({}, s.code, { tries });
    s.guess = { t: g.t, n: g.n + 1 };
    return { ok: false, error: s.code ? "wrong_code" : "code_cancelled", status: 400, state: s };
  }
  s.code = null; s.tokenHash = tokenHash; s.linkedAt = now; s.guess = null; s.idToken = null; s.idExp = 0;
  return { ok: true, state: s };
}
// A plugin call arrives. -> {ok, state, error?}; counts it against the per-minute and per-day limits.
export function linkUse(state, { tokenHash, now, day }) {
  if (!state || !state.tokenHash || !state.refreshToken || !same(state.tokenHash, tokenHash)) return { ok: false, error: "not_linked", status: 401, state };
  const s = Object.assign({}, state);
  const m = s.minute && now - s.minute.t < 60e3 ? s.minute : { t: now, n: 0 };
  const d = s.daily && s.daily.day === day ? s.daily : { day, n: 0 };
  if (m.n >= LINK.perMinute) return { ok: false, error: "rate_limited", status: 429, state: s };
  if (d.n >= LINK.perDay) return { ok: false, error: "daily_limit", status: 429, state: s };
  s.minute = { t: m.t, n: m.n + 1 }; s.daily = { day, n: d.n + 1 }; s.lastUsed = now; s.calls = (s.calls || 0) + 1;
  return { ok: true, state: s };
}
export const linkStatus = (state, uid) => !state || state.uid !== uid ? { linked: false, waiting: false }
  : { linked: !!state.tokenHash, waiting: !!(state.code), linkedAt: state.linkedAt || null, lastUsed: state.lastUsed || null, calls: state.calls || 0 };
