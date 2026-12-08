# WaterH bottle over Bluetooth (modules/bottle-ble)

Mizan listens to the WaterH bottle itself, so sips no longer need WaterH → Fitbit → Google (that chain broke on
Nov 3 2026; Aziz asked for the direct route on Dec 8 2026).

## What is known about the bottle (not a published spec)
Full reference: `protocol.md` in https://github.com/jacek-marchwicki/water (worked out from the WaterH Android app);
the listening half also in https://github.com/warrenjb/hydration-viewer. Re-implemented here from those descriptions,
not copied. Open Bluetooth UART, no pairing code. Verified on Aziz's bottle (build 439, Dec 8 2026) for listening.
- Advertises a name starting `WaterH`. Notifications: service `FFE0` / characteristic `FFE4`. Commands: service
  `FFE5` / characteristic `FFE9` (write without response, 20 bytes at most).
- Sip record, 13 bytes: `YY MM DD hh mm ss mlHi mlLo tdsHi tdsLo tag battery 00`.
- From the bottle: `PT len len n 06` + records (first log packet and a live sip), `n 06` + records (following
  packets), `RP 00 27|31 …` bottle info (battery at 6, clock at 9..14), `RP … 06 01|00` log has data / is empty,
  `RT … 02 pct` battery.
- To the bottle (the only things `CMD` builds): `47540001ff` info, `4754000106` send the sip log,
  `525000040306`+bytes got them (the bottle forgets them), `505400080703`+`YY MM DD hh mm ss` set clock,
  `505400040305`+ml daily goal, `505400040304`+ml today's total (the bottle's screen turns it into its %).

## The bottle's screen follows Mizan (Dec 8 2026)
After every connection `sync()`: info → clock if more than 2 minutes off → goal if it changed (the shell's `goalMl`,
the Water card's 3,000 / 3,500 ml) → today's total (`todayMl` = `dayFluid`, so hand-logged water and drinks count) →
sip log → acknowledge only when every packet of the round was understood → total again. A live sip triggers the same
round 2.5 s later; `tick()` (shell, every 15 s on screen) pushes a changed total or goal. Setting the goal or clock
makes the bottle blink once, so they are sent only when they differ. Reminder lights and LED modes are not touched.

## Off unless all three are true
1. **Offered** to the account: `features.bottle` on the Mizan service's `GET /v1/link/status` (owner account only;
   `BOTTLE_BLE = "off"` in `worker/wrangler.toml` withdraws it). Cached in localStorage `mizan-bottle-flag`, re-checked
   daily. Without it `html()` is `""`: no card, no scan, no permission prompt.
2. **Connected** on this phone: Today › Water › Connect the bottle (device-local `mizan-bottle`).
3. **Allowed**: Android's Nearby devices permission (Location on Android 11 and older).

## Data
`days/{date}.waterh = {ml, at, source: "bottle-ble", records: {"ble:<date>T<time>": {ml, s, e, o, m}}}`, the same
field and record store (`HealthConnectSync.applyRecords`) as the Fitbit and Health Connect feeds. A sip is keyed by
the bottle's own timestamp, so replays never double. While the bottle is connected here the other two feeds yield
(`owns()`); a day another feed filled with more water than the bottle replayed is left alone. Sips dated more than
45 days back or in the future (wrong bottle clock) are ignored.

## Files
- `bottle-ble.js`: `BottleBle` (`parsePacket`, `ingest`, `create` → `html(day)`, `enable`, `disable`, `resume`, `sync`, `tick`, `owns`).
- `android/WaterBottlePlugin.kt`: plugin `WaterBottle` (find, connect, subscribe, buffer raw packets, `write({hex})`; no parsing).
  Compiled copy next to `MainActivity` (the test checks they match). Connection lives while the app process does;
  no background service.
- Shell: `bottle`, block in the Water card, actions `bottleon`, `bottlesync`, `bottleoff`.

## When the bottle sends something else
The card's **What the bottle sent** box lists the last 12 raw packets and how each was read (or "not understood", or
the services found when `FFE0/FFE4` is missing). Fix `parseRecord` / `parsePacket` from a screenshot of it and add the
bytes as a test case.

Tests: `node --test modules/bottle-ble/bottle-ble.test.js`, and "WaterH bottle over Bluetooth" in `tests/app-phone.test.js`.
