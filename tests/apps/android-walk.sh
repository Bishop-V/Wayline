#!/usr/bin/env bash
# Runs the Android screenshot walk on a running emulator and copies the pictures to screenshots/.
# Expects the stand-in server (tests/apps/stub-server.mjs) on port 8787 of this computer.
set -euo pipefail
cd "$(dirname "$0")/../.."
read -r lon lat < <(node -e 'const r = require("./config/region.json"); console.log(r.center[0], r.center[1])')

# Keep telling the emulator where it is, at the region's centre, so "Your location" works in any region.
( for _ in $(seq 1 300); do adb emu geo fix "$lon" "$lat" >/dev/null 2>&1 || true; sleep 2; done ) &
feeder=$!
trap 'kill $feeder 2>/dev/null || true' EXIT

mkdir -p screenshots
status=0
(cd android && ./gradlew --stacktrace :app:connectedDebugAndroidTest -PwaylineServer=http://10.0.2.2:8787/ \
  -Pandroid.testInstrumentationRunnerArguments.class=io.github.bishop_v.wayline.ScreenshotTour) || status=$?
adb pull /data/local/tmp/wayline-screenshots/. screenshots/ || true
ls -l screenshots
if [ $status -ne 0 ]; then
  echo 'Why the walk stopped:'
  find android/app/build/outputs/androidTest-results -name '*.xml' -exec grep -A25 '<failure' {} \; | head -60 || true
  echo 'The app log:'
  adb logcat -d -t 400 | grep -iE 'wayline|AndroidRuntime|okhttp|FATAL' | tail -80 || true
fi
echo 'Requests the stand-in server answered:'
cat stub-server.log 2>/dev/null || true
exit $status
