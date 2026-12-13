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
echo "$out" | grep -q "^OK (" || { echo "::error::Widget render test failed (see above)"; exit 1; }
