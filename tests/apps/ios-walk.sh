#!/usr/bin/env bash
# Runs the iOS screenshot walk on a simulator and copies the pictures to screenshots/.
# Expects the stand-in server (tests/apps/stub-server.mjs) on port 8787 and ios/Wayline.xcodeproj made by xcodegen.
set -euo pipefail
cd "$(dirname "$0")/../.."
read -r lon lat < <(node -e 'const r = require("./config/region.json"); console.log(r.center[0], r.center[1])')

# The newest iPhone simulator this Xcode has.
device=$(xcrun simctl list devices available -j | node -e '
  const all = JSON.parse(require("fs").readFileSync(0, "utf8")).devices;
  const phones = Object.entries(all).filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([runtime, list]) => list.filter((d) => d.name.startsWith("iPhone")).map((d) => ({ ...d, runtime })));
  phones.sort((a, b) => a.runtime.localeCompare(b.runtime, undefined, { numeric: true }));
  console.log(phones.at(-1).udid);')
xcrun simctl boot "$device" || true
xcrun simctl bootstatus "$device" -b
# Where the person is, at the region's centre, and permission to use it, so "Your location" works in any region.
xcrun simctl privacy "$device" grant location io.github.bishop-v.wayline || true
xcrun simctl location "$device" set "$lat,$lon"

mkdir -p screenshots
# The app's own log, to show why the walk stops if it does.
xcrun simctl spawn "$device" log stream --level info --style compact --predicate 'process == "Wayline" OR (eventMessage CONTAINS[c] "wayline" AND (eventMessage CONTAINS[c] "terminat" OR eventMessage CONTAINS[c] "kill" OR eventMessage CONTAINS[c] "exit" OR eventMessage CONTAINS[c] "watchdog"))' > /tmp/wayline-app.log 2>&1 &
logger=$!
build=(-project ios/Wayline.xcodeproj -scheme Wayline -destination "id=$device" -only-testing:WaylineUITests
  -derivedDataPath ios/build -skipPackagePluginValidation CODE_SIGNING_ALLOWED=NO WAYLINE_SERVER=http://localhost:8787/)
status=0
set -o pipefail
xcodebuild build-for-testing "${build[@]}" || status=$?
# One walk per appearance, set on the simulator itself so the app follows it as it would on a phone.
for theme in light dark; do
  [ $status -eq 0 ] || break
  xcrun simctl ui "$device" appearance "$theme"
  rm -rf "ios/build/screenshots-$theme.xcresult"
  TEST_RUNNER_SCREENSHOT_DIR="$PWD/screenshots" TEST_RUNNER_SCREENSHOT_THEME="$theme" xcodebuild test-without-building "${build[@]}" \
    -resultBundlePath "ios/build/screenshots-$theme.xcresult" || status=$?
done
xcrun simctl ui "$device" appearance light
kill $logger 2>/dev/null || true
ls -l screenshots
grep -a 'TEMPFRAME\|setUserTracking' /tmp/wayline-app.log | cut -c1-400 | tail -20
if [ $status -ne 0 ]; then
  echo "The app's log (last lines):"
  tail -40 /tmp/wayline-app.log | cut -c1-300
  echo 'Crash reports:'
  sleep 20
  find ~/Library/Logs/DiagnosticReports -name '*Wayline*' -mmin -40 2>/dev/null | while read -r f; do
    echo "$f"
    python3 tests/apps/crash-summary.py "$f" || head -c 6000 "$f"
  done
fi
echo 'Requests the stand-in server answered:'
cat stub-server.log 2>/dev/null || true
exit $status
