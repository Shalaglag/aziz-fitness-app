#!/usr/bin/env bash
# Widget preview driver (run inside the emulator by .github/workflows/widget-preview.yml).
set -euo pipefail
apk=android/app/build/outputs/apk
adb install -r "$apk/debug/app-debug.apk"
adb install -r "$apk/androidTest/debug/app-debug-androidTest.apk"
out=$(adb shell am instrument -w -e class com.azizfitness.app.WidgetRenderTest com.azizfitness.app.test/androidx.test.runner.AndroidJUnitRunner)
echo "$out"
mkdir -p widgets
adb pull /sdcard/Android/data/com.azizfitness.app/files/widgets/. widgets/ || true
ls -la widgets
# One contact sheet (light | dark) printed as base64 too, for readers that can reach the job log but not artifact storage.
python3 -m pip install -q pillow >/dev/null 2>&1 && python3 tools/widget-preview/sheet.py widgets widgets/sheet.jpg && {
  echo "::group::sheet.jpg (base64)"; echo "SHEET-BEGIN"; base64 -w 0 widgets/sheet.jpg; echo; echo "SHEET-END"; echo "::endgroup::"; } || echo "no contact sheet"
echo "$out" | grep -q "^OK (" || { echo "::error::Widget render test failed (see above)"; exit 1; }
