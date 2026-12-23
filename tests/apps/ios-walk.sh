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
echo "Memory: $(( $(sysctl -n hw.memsize) / 1048576 )) MB, cores: $(sysctl -n hw.ncpu)"
# The app's own log, to show why the walk stops if it does.
xcrun simctl spawn "$device" log stream --level info --style compact --predicate 'process == "Wayline" OR (eventMessage CONTAINS[c] "wayline" AND (eventMessage CONTAINS[c] "terminat" OR eventMessage CONTAINS[c] "kill" OR eventMessage CONTAINS[c] "exit" OR eventMessage CONTAINS[c] "watchdog"))' > /tmp/wayline-app.log 2>&1 &
logger=$!
# The app's memory every few seconds.
( set +e
  for _ in $(seq 1 900); do pgrep -f 'Wayline.app/Wayline' >/dev/null && break; sleep 1; done
  for _ in $(seq 1 60); do
    pid=$(pgrep -n -f 'Wayline.app/Wayline')
    echo "$(date +%T) app ${pid:-none} rss_kb=$([ -n "$pid" ] && ps -o rss= -p "$pid")" >> /tmp/wayline-mem.log
    sleep 3
  done ) &
sampler=$!
status=0
set -o pipefail
TEST_RUNNER_SCREENSHOT_DIR="$PWD/screenshots" xcodebuild test \
  -project ios/Wayline.xcodeproj \
  -scheme Wayline \
  -destination "id=$device" \
  -only-testing:WaylineUITests \
  -derivedDataPath ios/build \
  -resultBundlePath ios/build/screenshots.xcresult \
  -skipPackagePluginValidation \
  CODE_SIGNING_ALLOWED=NO \
  WAYLINE_SERVER=http://localhost:8787/ || status=$?
ls -l screenshots
if [ $status -ne 0 ]; then
  echo "The app's log (last lines):"
  kill $logger $sampler 2>/dev/null || true
  wc -l /tmp/wayline-app.log
  tail -40 /tmp/wayline-app.log | cut -c1-300
  echo 'Why it ended:'
  grep -v ' Wayline\[' /tmp/wayline-app.log | cut -c1-400 | tail -30
  echo 'Memory over time:'; cat /tmp/wayline-mem.log
  echo 'Crash reports:'
  data=$(xcrun simctl get_app_container "$device" io.github.bishop-v.wayline data 2>/dev/null || true)
  [ -n "$data" ] && cat "$data/tmp/crash.txt" 2>/dev/null | head -150
  sleep 20
  ls -lt ~/Library/Logs/DiagnosticReports 2>/dev/null | head -5
  rm -rf /tmp/diag
  xcrun xcresulttool export diagnostics --path ios/build/screenshots.xcresult --output-path /tmp/diag >/dev/null 2>&1 || true
  { find ~/Library/Logs/DiagnosticReports -name '*Wayline*' -mmin -40; find /tmp/diag -name '*.ips' -o -name '*.crash'; } 2>/dev/null | while read -r f; do
    echo "$f"
    python3 tests/apps/crash-summary.py "$f" || head -c 6000 "$f"
  done
  find /tmp/diag -type f 2>/dev/null | head -30
fi
echo 'Requests the stand-in server answered:'
cat stub-server.log 2>/dev/null || true
exit $status
