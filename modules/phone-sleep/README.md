# Sleep estimated from phone use (modules/phone-sleep)

Fills "Hours slept last night" without a watch and without tapping anything in Samsung Health. Aziz said "ok do it"
on Dec 8 2026 after learning Samsung Health only suggests sleep unless it is recorded.

- **Opt-in, per phone** (localStorage `mizan-phone-sleep` = `{on}`), off for everyone by default. Switch: the link under
  the sleep box on Today, or Settings › Health Connect › "Sleep estimated from phone use".
- Needs Android **usage access** (`PACKAGE_USAGE_STATS`, a special access). Turning the switch on opens the system
  "Usage data access" page; the person allows Mizan there once. Nothing is read while the switch is off.
- Native `PhoneSleep` plugin (`android/PhoneSleepPlugin.kt`, copy in `android/app/src/main/java`, checked by the test):
  `hasAccess()`, `openAccess()`, `screenEvents({startMs,endMs})` → screen on/off and unlock/lock times only (Android 9+).
  No app names, no content. The maths runs on the phone; only the hours are saved.

## How the night is worked out (`estimate`)
- Use = unlocked until the screen goes off (screen on/off if the phone has no lock). A screen lit by a notification is
  not use. Uses under 5 minutes apart are one.
- Night = the longest stretch without use, 3 h or more, ending between 3:00 and 15:00, looking back to 18:00.
- A wake-up from 1:00 on with up to 45 minutes on the phone, and at least an hour without it on the other side, joins
  the halves; the minutes on the phone are taken off. Before 1:00 phone use is read as going to bed.
- Awake without touching the phone counts as sleep. It is an estimate; the box stays editable.

## Data and priority
`days/{date}.sleep` = hours, `sleepSrc = {source:"phone-estimate", at, from, to, awakeMin}`.
Typed hours > a night recorded through Health Connect (`health-connect-body` replaces an estimate) > the estimate.
A night the person cleared stays cleared (`sleepSrc {source:"manual", cleared:true}`). Checks today and yesterday on
open / resume, once a minute at most.

Tests: `node --test modules/phone-sleep/phone-sleep.test.js` and the "sleep estimated from phone use" case in
`tests/app-phone.test.js`. The usage-access page and real screen events can only be checked on a phone.
