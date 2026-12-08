# WaterH bottle over Bluetooth (modules/bottle-ble)

Mizan listens to the WaterH bottle itself, so sips no longer need WaterH → Fitbit → Google (that chain broke on
Nov 3 2026; Aziz asked for the direct route on Dec 8 2026).

## What is known about the bottle (not a published spec)
Worked out by the author of https://github.com/warrenjb/hydration-viewer on their own bottle; re-implemented here from
that description, not copied. No pairing code, no command to send.
- Advertises a name starting `WATERH`. Service `0xFFE0`, characteristic `0xFFE4` (notify).
- After a subscribe it replays saved sips, then sends each new sip as it happens.
- Record, 13 bytes: `YY MM DD hh mm ss ?? ml` + 5 unknown bytes (year − 2000, bottle's local clock, ml in one byte).
- Packet: `[len][type]` + records (len = length − 1), or a 6-byte header + records.
Unknown until Aziz's phone check: whether his model matches, byte 6, whether the bottle replays everything or only
what no app has taken yet, and whether its clock stays right without the WaterH app (it sets the clock).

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
- `bottle-ble.js`: `BottleBle` (`parsePacket`, `ingest`, `create` → `html(day)`, `enable`, `disable`, `resume`, `owns`).
- `android/WaterBottlePlugin.kt`: plugin `WaterBottle` (find, connect, subscribe, buffer raw packets; no parsing).
  Compiled copy next to `MainActivity` (the test checks they match). Connection lives while the app process does;
  no background service.
- Shell: `bottle`, block in the Water card, actions `bottleon`, `bottlesync`, `bottleoff`.

## When the bottle sends something else
The card's **What the bottle sent** box lists the last 12 raw packets and how each was read (or "not understood", or
the services found when `FFE0/FFE4` is missing). Fix `parseRecord` / `parsePacket` from a screenshot of it and add the
bytes as a test case.

Tests: `node --test modules/bottle-ble/bottle-ble.test.js`, and "WaterH bottle over Bluetooth" in `tests/app-phone.test.js`.
