# Mizan in ChatGPT (Dec 7 2026)

Aziz asked to read and update his Mizan account from ChatGPT on his Android phone, on his Plus plan, at no extra cost.

## What OpenAI allows (checked Dec 7 2026; re-check before changing anything)

| Route | Plus? | Source |
|---|---|---|
| Custom MCP server ("Add custom MCP server" under Plugins) | No. Read and write is Business / Enterprise / Edu; Pro is read-only; web-only setup | help.openai.com article 12584461 |
| Custom GPT with Actions | No. Personal accounts cannot create GPTs; all custom GPTs stop on Dec 11 2026 | help.openai.com article 20001519 |
| **Plugin whose MCP app is hosted on ChatGPT Sites** | **Yes**, all plans; write tools allowed with an approval prompt; personal accounts cannot share it | help.openai.com articles 20001547, 20001256 |

OpenAI does not document whether a Sites plugin works in the Android app or may call outside servers. Both were
tested on Aziz's account on Dec 7 with a throwaway Site ("Mizan test"): the tools ran in the ChatGPT Android app
and the Site's server reached this repo's Worker and Firestore.

## How it fits together

```
ChatGPT (web / Android)  ->  "Mizan" plugin = a private ChatGPT Site with an MCP server (thin: no logic, no data)
                         ->  Mizan service (worker/, Cloudflare Workers free plan): /v1/gpt/call, link token
                         ->  Firestore REST as the owner (his Firebase ID token), so firestore.rules apply
                         ->  the app on every device picks the change up through its normal live sync
```

- **All logic is in this repo** (`worker/src/account.js`, tested). The Site only forwards a tool name and its
  arguments, so tools change here, not in ChatGPT. The tool list is public at `GET /v1/gpt/tools` (no data in it).
- **Sign-in** (`worker/src/link.js`): Mizan → Settings → Account and sync → ChatGPT → *Get a connection code*.
  The app sends the signed-in owner's Firebase refresh token to the service (owner check as for Ask Claude); the
  service answers with a one-time code (8 characters, 10 minutes, 5 tries). Saying "Connect Mizan with code
  XXXX-XXXX" in ChatGPT makes the plugin trade the code for a long random link token, kept in the Site's private
  database; the service keeps only its hash. No password, API key or token is ever typed into a chat.
- **Limits:** owner's account only (`ALLOWED_EMAILS`), 40 calls a minute, 600 a day, every argument checked.
- **Disconnect** in the same Settings card forgets the refresh token and the link token's hash at once.
- **Safety rules in the tools:** deletes and overwrites answer with a preview until `confirm: true`; exact repeats
  (same food and calories that day, a second workout that day, a template of the same name, the same weigh-in) are
  held back until the user says so; calories cannot be set under the app's floor (1,800, or the questionnaire's
  own minimum) and lowering them is flagged; no exercise calories are added to a day's target.
- **Same data shapes as the app** (see the header of `worker/src/account.js`). `worker/test/account.test.js`
  compares the plan defaults, food slots and the exercise list with the shell and the logger, and fails if they drift.
  Regenerate the exercise list after the logger's library changes:
  `node -e 'require("./modules/workout-logger/workout-logger.js");require("fs").writeFileSync("worker/src/exercises.json",JSON.stringify(Object.values(globalThis.WorkoutLogger.library).map(e=>[e.id,e.name,e.part,e.cat]))+"\n")'`
- Not covered by the plugin's day target: diet-break, calorie-cycling and reverse-diet days are worked out inside
  the app; `get_day` names them when they are switched on rather than guessing the number.

## Tools (19)

Read: `get_day`, `search_foods`, `get_weights`, `get_targets`, `list_exercises`, `get_workouts`, `list_templates`.
Write: `log_food`, `update_food`, `save_custom_food`, `log_weight`, `update_targets`, `log_workout`, `update_workout`, `save_template`.
Delete (confirm first): `remove_food`, `remove_weight`, `remove_workout`, `remove_template`.

## Building or rebuilding the plugin (inside Aziz's ChatGPT, Sites)

A Site can only be created from inside the owner's ChatGPT (there is no outside deploy). Paste this as the request
for a new Site, then install the plugin it publishes (Plugins → Personal → Created by you):

> Create a private Site called "Mizan" (owner-only; the page shows one line: "Mizan plugin"). Add an MCP server to it:
>
> 1. On the server, GET https://mizan-coach.a47alshaheen.workers.dev/v1/gpt/tools . It returns {tools:[{name,title,description,inputSchema,readOnly,destructive}]}. Expose every one of those tools with exactly that name, title, description and inputSchema. Set annotations readOnlyHint = readOnly and destructiveHint = destructive. Load the list at startup and cache it for an hour, so new tools appear without a rebuild.
> 2. Each of those tools does only this: POST https://mizan-coach.a47alshaheen.workers.dev/v1/gpt/call with JSON {"tool": <name>, "args": <the arguments>} and header Authorization: Bearer <link token>. Return the response JSON as the tool result text, also when the status is not 200 (the body then has "error" and "message"). If the status is 401, return: "Mizan is not connected. Open Mizan > Settings > Account and sync > ChatGPT, tap Get a connection code, then tell me: Connect Mizan with code XXXX-XXXX."
> 3. Add a tool connect_mizan with one string input "code" (not read-only): POST https://mizan-coach.a47alshaheen.workers.dev/v1/link/claim with {"code": code}. On 200 the body is {"token": "..."}: store the token in the Site's database (one row, replacing any older one) and return "Connected to Mizan." Otherwise return "That code did not work (" + error + "). Get a new code in Mizan and try again." Never return, log or display the token anywhere, and add no page, route or tool that can read it.
> 4. Add a read-only tool mizan_status with no input that says whether a token is stored (never the token).
> 5. Plugin description: "Read and update my Mizan fitness account: food and macros, weigh-ins, workouts, templates and targets." Instructions for the model: "Read get_day before logging food. Never invent nutrition numbers: use search_foods, numbers the user gave, or ask. When a tool answers needs_confirmation or duplicate, ask the user and only then call it again with confirm or allow_duplicate. Never lower calorie targets unless the user asked for that exact change. Weights are kg; lifting weights use each exercise's own unit."
>
> Then publish the Site so only I can access it.

## Tests

- `node --test worker/test/account.test.js` (in `npm test`): tools against an in-memory store, the link rules, the Firestore client.
- `cd worker && npm ci && node test/e2e-link.mjs`: the Worker in the local Cloudflare runtime with mock Google sign-in
  and a mock Firestore that only serves `users/{own uid}`: pairing, wrong codes, owner-only, reads and writes, Disconnect.
- `tests/app-phone.test.js` "Connect ChatGPT": the Settings card at phone width.
