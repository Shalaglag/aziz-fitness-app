/* Firestore over REST, as the signed-in person (their Firebase ID token), so firestore.rules decide every read
 * and write exactly as they do for the app. No service account, no admin access.
 *
 *   userStore({projectId, uid, idToken, fetch}) -> { get, list, recent, range, set, merge, remove }
 *   exchangeRefreshToken({apiKey, refreshToken, fetch}) -> { idToken, uid, expiresAt }
 */
import { err } from "./core.js";

const DEFAULT_BASE = "https://firestore.googleapis.com/v1";

// ---- value encoding --------------------------------------------------------------------------------------
export function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return { nullValue: null };
    return Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.filter(x => x !== undefined).map(encodeValue) } };
  if (typeof v === "object") return { mapValue: { fields: encodeFields(v) } };
  return { nullValue: null };
}
export function encodeFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined) out[k] = encodeValue(v);
  return out;
}
export function decodeValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return !!v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return ((v.arrayValue && v.arrayValue.values) || []).map(decodeValue);
  if ("mapValue" in v) return decodeFields((v.mapValue && v.mapValue.fields) || {});
  if ("referenceValue" in v) return v.referenceValue;
  if ("bytesValue" in v) return v.bytesValue;
  if ("geoPointValue" in v) return v.geoPointValue;
  return null;
}
export function decodeFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}
// A field path segment: plain identifiers as they are, anything else in backticks.
const seg = k => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : "`" + String(k).replace(/\\/g, "\\\\").replace(/`/g, "\\`") + "`";
const idOk = id => typeof id === "string" && id.length > 0 && id.length <= 200 && !id.includes("/") && id !== "." && id !== "..";
const colOk = c => /^[a-z][a-z0-9_]{0,40}$/i.test(c || "");

// ---- the store ----------------------------------------------------------------------------------------------
export function userStore({ projectId, uid, idToken, fetch: f, base }) {
  const doFetch = f || fetch, BASE = base || DEFAULT_BASE; // base: test override only
  if (!projectId || !uid || !idToken) throw err("not_linked", 401);
  const db = "projects/" + projectId + "/databases/(default)/documents";
  const root = db + "/users/" + encodeURIComponent(uid);
  const headers = { authorization: "Bearer " + idToken, "content-type": "application/json" };
  const path = (c, id) => { if (!colOk(c) || !idOk(id)) throw err("bad_request", 400); return root + "/" + c + "/" + encodeURIComponent(id); };

  async function call(url, init) {
    let res;
    try { res = await doFetch(url, Object.assign({ headers }, init)); } catch (e) { throw err("store_unreachable", 502); }
    if (res.status === 404) return { status: 404, body: null };
    const body = await res.json().catch(() => null);
    if (res.status === 401) throw err("link_expired", 401);
    if (res.status === 403) throw err("not_allowed", 403);
    if (res.status === 409 || (res.status === 400 && body && body.error && body.error.status === "FAILED_PRECONDITION")) return { status: 409, body };
    if (res.status === 429) throw err("store_busy", 429);
    if (!res.ok) throw err("store_error", 502);
    return { status: res.status, body };
  }
  const shape = d => d && d.fields ? { data: decodeFields(d.fields), updateTime: d.updateTime || null, id: String(d.name || "").split("/").pop() } : null;

  return {
    uid,
    // {data, updateTime} or null when the document doesn't exist
    async get(c, id) { const r = await call(BASE + "/" + path(c, id), { method: "GET" }); return r.status === 404 ? null : shape(r.body); },
    // every document of a (small) collection
    async list(c, max) {
      if (!colOk(c)) throw err("bad_request", 400);
      const out = []; let token = "";
      for (let page = 0; page < 10 && out.length < (max || 1000); page++) {
        const r = await call(BASE + "/" + root + "/" + c + "?pageSize=300" + (token ? "&pageToken=" + encodeURIComponent(token) : ""), { method: "GET" });
        ((r.body && r.body.documents) || []).forEach(d => { const s = shape(d); if (s) out.push(s); });
        token = r.body && r.body.nextPageToken; if (!token) break;
      }
      return out;
    },
    // newest documents first by a field (or by id when field is "__name__"), optionally within [from, to]
    async query(c, { field, from, to, limit, desc }) {
      if (!colOk(c)) throw err("bad_request", 400);
      const fieldRef = { fieldPath: field || "__name__" };
      const val = v => field && field !== "__name__" ? encodeValue(v) : { referenceValue: root + "/" + c + "/" + v };
      const filters = [];
      if (from !== undefined && from !== null) filters.push({ fieldFilter: { field: fieldRef, op: "GREATER_THAN_OR_EQUAL", value: val(from) } });
      if (to !== undefined && to !== null) filters.push({ fieldFilter: { field: fieldRef, op: "LESS_THAN_OR_EQUAL", value: val(to) } });
      const structuredQuery = { from: [{ collectionId: c }], orderBy: [{ field: fieldRef, direction: desc === false ? "ASCENDING" : "DESCENDING" }], limit: Math.max(1, Math.min(+limit || 50, 500)) };
      if (filters.length === 1) structuredQuery.where = filters[0];
      if (filters.length > 1) structuredQuery.where = { compositeFilter: { op: "AND", filters } };
      const r = await call(BASE + "/" + root + ":runQuery", { method: "POST", body: JSON.stringify({ structuredQuery }) });
      return (Array.isArray(r.body) ? r.body : []).map(x => shape(x.document)).filter(Boolean);
    },
    // Replace the whole document. opts.updateTime = only if unchanged since read; opts.mustNotExist = only create.
    // -> true, or false when that condition failed (someone else wrote first).
    async set(c, id, doc, opts) {
      const q = [];
      if (opts && opts.updateTime) q.push("currentDocument.updateTime=" + encodeURIComponent(opts.updateTime));
      if (opts && opts.mustNotExist) q.push("currentDocument.exists=false");
      const r = await call(BASE + "/" + path(c, id) + (q.length ? "?" + q.join("&") : ""), { method: "PATCH", body: JSON.stringify({ fields: encodeFields(doc) }) });
      return r.status !== 409 && r.status !== 404;
    },
    // Write only the named top-level fields (the way the app's outbox merges days and prefs).
    async merge(c, id, fields, opts) {
      const keys = Object.keys(fields || {}); if (!keys.length) return true;
      const q = keys.map(k => "updateMask.fieldPaths=" + encodeURIComponent(seg(k)));
      if (opts && opts.updateTime) q.push("currentDocument.updateTime=" + encodeURIComponent(opts.updateTime));
      const r = await call(BASE + "/" + path(c, id) + "?" + q.join("&"), { method: "PATCH", body: JSON.stringify({ fields: encodeFields(fields) }) });
      return r.status !== 409 && r.status !== 404;
    },
    async remove(c, id, opts) {
      const q = opts && opts.updateTime ? "?currentDocument.updateTime=" + encodeURIComponent(opts.updateTime) : "";
      const r = await call(BASE + "/" + path(c, id) + q, { method: "DELETE" });
      return r.status !== 409;
    },
  };
}

// A Firebase refresh token -> a fresh ID token for the same account (the same call the app's SDK makes).
export async function exchangeRefreshToken({ apiKey, refreshToken, fetch: f, base }) {
  if (!apiKey) throw err("not_configured", 503);
  if (!refreshToken) throw err("not_linked", 401);
  let res;
  try {
    res = await (f || fetch)((base || "https://securetoken.googleapis.com/v1") + "/token?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(refreshToken),
    });
  } catch (e) { throw err("auth_unavailable", 503); }
  const j = await res.json().catch(() => null);
  if (res.status === 400 || res.status === 401 || res.status === 403) throw err("link_expired", 401); // signed out, password changed or account disabled
  if (!res.ok || !j || !j.id_token) throw err("auth_unavailable", 503);
  return { idToken: j.id_token, uid: j.user_id, refreshToken: j.refresh_token || refreshToken, expiresAt: Date.now() + (Math.max(60, +j.expires_in || 3600) - 300) * 1000 };
}
