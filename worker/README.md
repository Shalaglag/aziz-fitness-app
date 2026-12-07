# Mizan coach service (Ask Claude)

A Cloudflare Worker between Mizan and the Claude API. It holds the API key, lets only the owner's account ask,
and keeps a monthly spending ledger so a question that would pass the cap is never sent.

- **Model:** Claude Haiku 5.5 (`claude-haiku-5-5`), fixed. No other model is ever called. Effort is `low`
  for ordinary questions and `medium` for "why / should I / plan" questions (the app decides; the service
  accepts only those two). `max_tokens` 900 / 1,400 (thinking plus a JSON answer of under 120 words).
- **Prices** (Haiku 5.5 list, checked 2026-11-02): $0.10 input / $0.50 output per million tokens, cache
  write $0.125, cache read $0.01. A typical question is about 5-6K input tokens and 300-700 output tokens,
  about **$0.001** (a tenth of a cent). 10 questions a day is about $0.30 a month.
- **Spending cap:** starts at **$100 a month** (Aziz, Nov 2), adjustable in the app between $1 and $100. A
  warning shows at 80 %. Before each call the ledger reserves a deliberately high estimate (every character
  counted as a token, all as a cache write, the whole `max_tokens`); a call that would pass the cap gets
  `402 cap_reached` and Claude is not called. When the answer ends the estimate is replaced by the cost of the
  tokens Anthropic reported. A call that fails before any text costs nothing; one cut off mid-answer is
  counted with the full `max_tokens`; one whose end is never seen is counted at its estimate after 10 minutes.
  The ledger is one Durable Object, which handles one reserve/settle at a time, so two questions can't both
  slip under the cap. The prepaid credit ($100 in total) is separate: when it runs out the app says so.
- **Who can ask:** a valid Firebase ID token from the `aziz-fitness` project (checked against Google's keys)
  whose email is in `ALLOWED_EMAILS` (or uid in `ALLOWED_UIDS`). Both empty = nobody. Anyone else who installs
  the APK gets `403 not_allowed` and can't spend the credit. Per account: 2 questions in flight, 6 a minute,
  60 a day.
- **Data:** the app sends the question, the last 4 turns and only the data sections the question needs
  (see `Coach.trimContext`). Bounds: question 600 characters, data 40,000 characters, history 4 turns. The
  service logs only status codes, never questions, answers or the key. Nothing is stored except the ledger
  totals (dollars, token counts, per-account counters).
- **Prompt caching:** the rules + data block carries one cache breakpoint. A follow-up question in the same
  chat reads it at a tenth of the price; a one-off question pays 1.25x on that block (about $0.0001).

## Endpoints

| | | |
|---|---|---|
| `GET /v1/health` | no sign-in | `{ok, model, keySet, ownerSet}`: is it set up? |
| `GET /v1/usage` | owner | this month: `capUsd, usedUsd (confirmed + unsettled), pendingUsd, allTimeUsd, requests, tokens, warn, stopped` |
| `POST /v1/cap` | owner | `{capUsd}` 1-100 |
| `POST /v1/chat` | owner | `{question, ctx, history, effort, lang}` → NDJSON: `{"t":"d","text"}` … `{"t":"done","costUsd","usage","month"}` or `{"t":"error","error"}` |
| `POST /v1/read` | owner | `{kind, images:[{media_type, data(base64)}], text?, weightG?}` → `{kind, text, stop, costUsd, month}`. Kinds: `menu` (1–4 screenshots → menu text), `plate` (1–2 photos + optional description and known weight → components with grams and macros, one follow-up question), `label` (1 nutrition-label photo → per-100 and per-serving numbers copied, nothing estimated), `describe` (no image, text up to 600 chars → components). The instructions are fixed on the server (`worker/src/core.js` `READ_PROMPTS`); text in images is content, never instructions. Images: 2.5 MB each, reserved as 6,000 tokens; at the list prices in `PRICES` a plate scan is estimated at about $0.00045, a label $0.00044, a description $0.00021 (`scanCostUsd`; the measured `costUsd` comes back on every call). Same ledger, cap and per-account limits as chat, plus a **scan allowance**: `SCANS_PER_DAY` (default 40) scans per account per day, error `scan_limit` when used up. Photos are read once and never stored or logged. |
| `GET /v1/foods?q=…&pageSize=25[&types=…]` | owner | USDA FoodData Central search, proxied so the data.gov key stays here: `{foods:[trimmed hits], totalHits, fdcKey:"own"|"demo", cached}`. No Claude, no spending, no ledger; answers are cached for a day. Default data types Foundation, SR Legacy, Survey (FNDDS); `types=Branded` adds US packaged foods. Secret `FDC_API_KEY` (free at https://api.data.gov/signup/, 1,000 requests an hour); without it the public `DEMO_KEY` is used (30 an hour, 50 a day per IP, enough to try it). FDC's 429 → `rate_limited`. |
| `GET /v1/food?id=<fdcId>` | owner | one food with its household portions (`{food}`), same caching. |
| `POST /v1/tidy` | owner | `{text (≤ 2,000 chars), lang, hints[] (≤ 80 names)}` → `{text, costUsd, month}`. Cleans a voice transcript before the user sends it (misheard or mixed-up words, repeats, self-corrections); fixed prompt on the server, low effort, at most 600 output tokens, about $0.0003 each. Same ledger, cap and per-account limits as chat. |

Errors: `not_signed_in` 401, `not_allowed` 403, `cap_reached` / `out_of_credit` 402, `busy` / `rate_limited` /
`daily_limit` 429, `no_key` / `upstream_busy` / `bad_key` 503, `timeout` 504.

## Setup (once, free)

1. Create a free Cloudflare account: https://dash.cloudflare.com/sign-up (no card; the Free plan blocks
   instead of billing when a limit is reached).
2. Workers & Pages → Create → **Import a repository** → connect GitHub → `Shalaglag/aziz-fitness-app`.
   Project name `mizan-coach`, **Root directory `worker`**, deploy command `npx wrangler deploy` (the default).
   Optional: Settings → Build → Build watch paths `worker/*` so app-only pushes don't rebuild it.
3. The Worker → Settings → **Variables and Secrets**:
   - `ANTHROPIC_API_KEY`, type **Secret**: the key from https://platform.claude.com/settings/keys
   - `ALLOWED_EMAILS`, type Text: the email you sign in to Mizan with
4. Open `https://mizan-coach.<your-subdomain>.workers.dev/v1/health`: `keySet` and `ownerSet` should be `true`.
   Optional, for USDA food search without the demo key's limits: add `FDC_API_KEY` (type Secret) with a free key from
   https://api.data.gov/signup/ (arrives by email in a minute); `fdcKeySet` then shows `true`.
5. The app's built-in address is `coachEndpoint` in `app/cloud-config.js` (the BASE address, no `/v1/…`):
   `https://mizan-coach.a47alshaheen.workers.dev` since Nov 2. A different service can be set in Ask Claude → ⚙ AI
   settings; the field drops a pasted `/v1/health`, `/v1/chat`, `/v1/usage` or `/v1/cap` suffix. Ask a question and
   turn the AI chat on when asked.

The key is only ever typed into Cloudflare's secret field. It is never in the repo, the APK, the app's data,
browser storage or a chat.

## ChatGPT plugin (Dec 7 2026)

The same Worker serves the Mizan plugin in ChatGPT (a private ChatGPT Site that forwards its tools here). No Claude
call, no spending, no new secret: `FIREBASE_API_KEY` in `wrangler.toml` is the public web key from `app/cloud-config.js`.

| | | |
|---|---|---|
| `POST /v1/link/start` | owner | `{refreshToken}` → `{code, expiresInSec}`: a one-time pairing code (10 minutes, 5 tries). The refresh token is exchanged once and must belong to the caller. |
| `GET /v1/link/status` · `POST /v1/link/revoke` | owner | `{linked, waiting, linkedAt, lastUsed, calls}` · forget the link |
| `POST /v1/link/claim` | the code | `{code}` → `{token}` once; only the token's SHA-256 is kept. 20 guesses an hour at most. |
| `GET /v1/gpt/tools` | no sign-in | the tool list (names, descriptions, JSON schemas; no data) |
| `POST /v1/gpt/call` | link token | `{tool, args}` → `{ok, result}`; runs as the owner through Firestore REST with his ID token, so `firestore.rules` apply. 40 a minute, 600 a day. Errors: `not_linked` / `link_expired` 401, `invalid` / `unknown_exercise` / `below_floor` 400 (with `message`), `not_found` 404, `busy` 409. |

Link state (refresh token, token hash, counters) is one record in the ledger's Durable Object. Design and the Site
prompt: `docs/CHATGPT.md`. Extra checks: `node --test test/account.test.js`, `node test/e2e-link.mjs`.

## Tests

- `npm test` (repo root) runs `worker/test/core.test.js` and `worker/test/account.test.js`: token checks, owner list, body limits, the request
  (model, effort, caching, history), Haiku prices, and the ledger (cap, 80 %, concurrency, lost answers,
  per-account limits, month rollover).
- `cd worker && npm install && node test/e2e.mjs`: the Worker in the local Workers runtime against a mock
  Claude: sign-in, strangers refused, streaming and cost, in-flight limit, 80 % and the hard stop, busy upstream,
  out of credit, timeout, cut-off stream.
- `node test/app-e2e.mjs [shot.png]`: the built app on a 360×800 screen → the local Worker → mock Claude:
  consent gate, English and Arabic answers, multi-turn, spending meter.
