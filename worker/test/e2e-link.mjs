// End-to-end check of the ChatGPT link in the local Cloudflare runtime (wrangler dev) with mock Google sign-in
// and a mock Firestore that enforces "only your own users/{uid}". Not part of npm test: run `node test/e2e-link.mjs`.
import http from "node:http";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodeFields, decodeFields } from "../src/firestore.js";

const PID = "aziz-fitness";
const b64u = buf => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pub = await crypto.subtle.exportKey("jwk", kp.publicKey);
async function token(claims) {
  const now = Math.floor(Date.now() / 1000), h = b64u(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const p = b64u(JSON.stringify(Object.assign({ iss: "https://securetoken.google.com/" + PID, aud: PID, sub: "uidAziz", iat: now, exp: now + 3600, email: "aziz@example.com" }, claims)));
  return h + "." + p + "." + b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(h + "." + p)));
}
// refresh token -> account; the mock Firestore reads the uid back out of the ID token it is given
const REFRESH = { "refresh-aziz-0123456789abcdef": "uidAziz", "refresh-stranger-0123456789abc": "uidStranger" };
const docs = {}; let clock = 0; const fsCalls = [];
const mock = http.createServer((req, res) => {
  const send = (st, o) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.url === "/jwks") { res.setHeader("cache-control", "max-age=60"); return send(200, { keys: [{ kty: "RSA", n: pub.n, e: pub.e, kid: "k1", alg: "RS256" }] }); }
  let body = ""; req.on("data", c => body += c); req.on("end", async () => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/st/token") { const rt = new URLSearchParams(body).get("refresh_token"), uid = REFRESH[rt]; if (!uid) return send(400, { error: { message: "INVALID_REFRESH_TOKEN" } });
      return send(200, { id_token: await token({ sub: uid, email: uid === "uidAziz" ? "aziz@example.com" : "x@y.z" }), user_id: uid, refresh_token: rt, expires_in: "3600" }); }
    if (u.pathname.startsWith("/fs/")) {
      const tok = String(req.headers.authorization || "").replace(/^Bearer /, ""); let uid = null; try { uid = JSON.parse(Buffer.from(tok.split(".")[1], "base64url")).sub; } catch (e) {}
      const m = /^\/fs\/projects\/aziz-fitness\/databases\/\(default\)\/documents\/users\/([^/:]+)(.*)$/.exec(decodeURIComponent(u.pathname));
      fsCalls.push(req.method + " " + decodeURIComponent(u.pathname));
      if (!m || !uid || m[1] !== uid) return send(403, { error: { status: "PERMISSION_DENIED" } }); // the rule: only your own data
      const rest = m[2], key = uid + rest;
      if (rest === ":runQuery") { const q = JSON.parse(body).structuredQuery, c = q.from[0].collectionId; return send(200, Object.keys(docs).filter(k => k.startsWith(uid + "/" + c + "/")).map(k => ({ document: { name: k, fields: docs[k].fields, updateTime: docs[k].t } }))); }
      if (req.method === "GET" && rest.split("/").length === 2) return send(200, { documents: Object.keys(docs).filter(k => k.startsWith(key + "/")).map(k => ({ name: k, fields: docs[k].fields, updateTime: docs[k].t })) });
      if (req.method === "GET") return docs[key] ? send(200, { name: key, fields: docs[key].fields, updateTime: docs[key].t }) : send(404, { error: { status: "NOT_FOUND" } });
      if (req.method === "DELETE") { delete docs[key]; return send(200, {}); }
      if (req.method === "PATCH") {
        const want = u.searchParams.get("currentDocument.updateTime"), mustNot = u.searchParams.get("currentDocument.exists") === "false";
        if ((want && (!docs[key] || docs[key].t !== want)) || (mustNot && docs[key])) return send(400, { error: { status: "FAILED_PRECONDITION" } });
        const mask = u.searchParams.getAll("updateMask.fieldPaths"), f = JSON.parse(body).fields || {};
        docs[key] = { fields: mask.length && docs[key] ? Object.assign({}, docs[key].fields, Object.fromEntries(mask.map(k => [k, f[k]]))) : f, t: "T" + (++clock) };
        return send(200, { name: key, fields: docs[key].fields, updateTime: docs[key].t });
      }
    }
    send(404, {});
  });
});
await new Promise(r => mock.listen(0, "127.0.0.1", r));
const MP = mock.address().port, M = "http://127.0.0.1:" + MP;
const PORT = 8890 + Math.floor(Math.random() * 100);
const vars = { FIREBASE_JWKS_URL: M + "/jwks", SECURETOKEN_URL: M + "/st", FIRESTORE_URL: M + "/fs", ALLOWED_EMAILS: "aziz@example.com" };
const wr = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", mkdtempSync(path.join(tmpdir(), "link-")), "--show-interactive-dev-session=false", ...Object.entries(vars).flatMap(([k, v]) => ["--var", k + ":" + v])], { stdio: ["ignore", "pipe", "pipe"], detached: true, env: Object.assign({}, process.env, { WRANGLER_SEND_METRICS: "false" }) });
let log = ""; wr.stdout.on("data", d => log += d); wr.stderr.on("data", d => log += d);
const base = "http://127.0.0.1:" + PORT;
for (let i = 0; i < 120; i++) { try { const r = await fetch(base + "/v1/health"); if (r.ok) break; } catch (e) {} await new Promise(r => setTimeout(r, 500)); }

const results = [];
const check = async (name, fn) => { try { await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 20000))]); results.push("ok   " + name); } catch (e) { results.push("FAIL " + name + ": " + e.message.slice(0, 400).replace(/\n/g, " ")); } console.log(results[results.length - 1]); };
const owner = await token({}), stranger = await token({ sub: "uidStranger", email: "someone@else.com" });
const post = (p, body, t) => fetch(base + p, { method: "POST", headers: Object.assign({ "content-type": "application/json" }, t ? { authorization: "Bearer " + t } : {}), body: JSON.stringify(body || {}) });
const call = async (t, tool, args) => { const r = await post("/v1/gpt/call", { tool, args }, t); return { status: r.status, j: await r.json() }; };
let code = "", link = "";
try {
  await check("tool list is public and has no data", async () => { const j = await (await fetch(base + "/v1/gpt/tools")).json(); assert.ok(j.tools.length >= 19); assert.ok(j.tools.find(t => t.name === "log_food").inputSchema); ["get_activity_summary", "get_energy_balance", "get_weekly_review", "save_recipe"].forEach(n => assert.ok(j.tools.find(t => t.name === n), n)); });
  await check("calls without a link token, or with a made-up one, are refused", async () => { assert.equal((await call("", "get_day", {})).status, 401); assert.equal((await call("mzl_" + "0".repeat(64), "get_day", {})).status, 401); assert.equal((await call(owner, "get_day", {})).status, 401); });
  await check("pairing can only be started by the signed-in owner, with the owner's own refresh token", async () => {
    assert.equal((await post("/v1/link/start", { refreshToken: "refresh-aziz-0123456789abcdef" })).status, 401);
    assert.equal((await post("/v1/link/start", { refreshToken: "refresh-stranger-0123456789abc" }, stranger)).status, 403);
    assert.equal((await post("/v1/link/start", { refreshToken: "refresh-stranger-0123456789abc" }, owner)).status, 403, "someone else's refresh token");
    assert.equal((await post("/v1/link/start", { refreshToken: "nonsense-nonsense-nonsense" }, owner)).status, 401);
    const r = await post("/v1/link/start", { refreshToken: "refresh-aziz-0123456789abcdef" }, owner); assert.equal(r.status, 200); code = (await r.json()).code; assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.deepEqual(await (await fetch(base + "/v1/link/status", { headers: { authorization: "Bearer " + owner } })).json(), { linked: false, waiting: true, linkedAt: null, lastUsed: null, calls: 0, features: { activity: true, bottle: true } });
  });
  await check("a wrong code is refused; the right code gives a token once", async () => {
    assert.equal((await post("/v1/link/claim", { code: "AAAA-AAAA" })).status, 400);
    const r = await post("/v1/link/claim", { code: code.toLowerCase() }); assert.equal(r.status, 200); link = (await r.json()).token; assert.match(link, /^mzl_[0-9a-f]{64}$/);
    assert.equal((await post("/v1/link/claim", { code })).status, 400);
  });
  await check("the plugin reads and writes the owner's data, under users/{owner uid} only", async () => {
    const a = await call(link, "log_food", { name: "Chicken 200 g", calories: 330, protein: 62, carbs: 0, fat: 7 }); assert.equal(a.status, 200); assert.equal(a.j.result.logged, true);
    const dup = await call(link, "log_food", { name: "Chicken 200 g", calories: 330 }); assert.equal(dup.j.result.duplicate, true);
    const d = await call(link, "get_day", {}); assert.equal(d.j.result.eaten.kcal, 330); assert.equal(d.j.result.target.calories, 2000); assert.equal(d.j.result.food.length, 1);
    const key = Object.keys(docs).find(k => k.startsWith("uidAziz/days/")); assert.ok(key); const day = decodeFields(docs[key].fields); assert.equal(day.food[0].name, "Chicken 200 g"); assert.equal(day.food[0].eaten, true);
    assert.ok(fsCalls.length && fsCalls.every(c => c.includes("/documents/users/uidAziz")), "every Firestore call stays inside the owner's own data");
    const w = await call(link, "log_weight", { kg: 85.4 }); assert.equal(w.j.result.logged, true);
    const rm = await call(link, "remove_food", { id: d.j.result.food[0].id }); assert.equal(rm.j.result.needs_confirmation, true);
    const bad = await call(link, "log_food", { name: "x", calories: -1 }); assert.equal(bad.status, 400); assert.equal(bad.j.error, "invalid"); assert.ok(bad.j.message);
    const t = await call(link, "update_targets", { calories: 1500, confirm: true }); assert.equal(t.status, 400); assert.equal(t.j.error, "below_floor");
    assert.equal((await call(link, "nope", {})).status, 404);
  });
  await check("status shows the link; Disconnect stops the plugin at once", async () => {
    const st = await (await fetch(base + "/v1/link/status", { headers: { authorization: "Bearer " + owner } })).json(); assert.equal(st.linked, true); assert.ok(st.calls >= 5);
    assert.equal((await post("/v1/link/revoke", {}, stranger)).status, 403);
    assert.equal((await post("/v1/link/revoke", {}, owner)).status, 200);
    assert.equal((await call(link, "get_day", {})).status, 401);
  });
} finally { try { process.kill(-wr.pid, "SIGTERM"); } catch (e) {} mock.close(); }
const failed = results.some(r => r.startsWith("FAIL"));
console.log(failed ? "e2e-link: FAILED" : "e2e-link: all " + results.length + " checks passed");
if (failed) console.log(log.slice(-3000));
process.exit(failed ? 1 : 0);
