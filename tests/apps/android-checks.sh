#!/usr/bin/env bash
# Runs the Android app checks on a running emulator, one at a time, so that one failure or crash doesn't hide the
# rest. Expects the stand-in server, started with STUB_CHECKS=1, on port 8787 of this computer, and the debug app
# and its test APK built with -PwaylineServer=http://10.0.2.2:8787/.
#
# A failed check leaves its picture, a screen recording and the app's log in check-results/<name>/.
# Name one class to run only its checks: tests/apps/android-checks.sh LayersTest
set -uo pipefail
cd "$(dirname "$0")/../.."
app=io.github.bishop_v.wayline
runner=$app.test/androidx.test.runner.AndroidJUnitRunner
only=${1:-}
# No call to the emulator may hang the job: one that stops answering would otherwise hold it to its time limit.
adb() { timeout -k 10 120 adb "$@"; }
read -r lon lat < <(node -e 'const r = require("./config/region.json"); console.log(r.center[0], r.center[1])')

adb install -r -t android/app/build/outputs/apk/debug/app-debug.apk >/dev/null || exit 1
adb install -r -t android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk >/dev/null || exit 1
# Another app's "isn't responding" box would cover ours. Ours is still found in the log.
adb shell settings put global hide_error_dialogs 1
adb shell settings put system accelerometer_rotation 0

# Keep telling the emulator where it is, at the region's centre, so "Your location" works in any region.
( while true; do adb emu geo fix "$lon" "$lat" >/dev/null 2>&1; sleep 2; done ) &
feeder=$!
trap 'kill $feeder 2>/dev/null' EXIT

# The runner lists the checks without running them, so a new one can't be left out.
checks=$(adb shell am instrument -w -r -e log true -e package $app.checks $runner | tr -d '\r' |
  awk -F= '/^INSTRUMENTATION_STATUS: class=/ {class=$2} /^INSTRUMENTATION_STATUS: test=/ {print class "#" $2}' |
  sort -u)
[ -n "$only" ] && checks=$(grep -F ".$only#" <<<"$checks")
if [ -z "$checks" ]; then
  echo '::error::No checks were found in the test APK.'
  exit 1
fi

results=check-results
rm -rf $results
mkdir -p $results
summary=$results/summary.md
printf '| Check | Result |\n| --- | --- |\n' >$summary
failed=0

for check in $checks; do
  if ! adb shell true; then
    echo '::error::The emulator stopped answering, so the checks after this one did not run.'
    echo "| The rest | **Not run:** the emulator stopped answering |" >>$summary
    failed=$((failed + 1))
    break
  fi
  name=${check#"$app".checks.}
  name=${name/\#/.}
  folder=$results/$name
  mkdir -p "$folder"
  # Later steps of a check keep what the first one left, to see that it lasts.
  if [[ $check =~ \#step[2-9] ]]; then adb shell am force-stop $app; else adb shell pm clear $app >/dev/null; fi
  adb shell settings put system font_scale 1.0
  adb shell settings put system user_rotation 0
  adb shell cmd uimode night no >/dev/null 2>&1
  curl -fsS 'http://localhost:8787/stub/faults?down=false' >/dev/null || echo 'The stand-in server is not answering.'
  adb shell rm -f /data/local/tmp/wayline-check.png /data/local/tmp/wayline-check.mp4
  adb logcat -c
  timeout -k 10 450 adb shell screenrecord --bit-rate 1500000 --size 540x1200 /data/local/tmp/wayline-check.mp4 >/dev/null 2>&1 &
  recording=$!

  echo "::group::$name"
  timeout -k 10 420 adb shell am instrument -w -e class "$check" $runner >"$folder/output.txt" 2>&1
  adb logcat -d >"$folder/logcat.txt"
  adb shell pkill -INT screenrecord >/dev/null 2>&1
  wait $recording 2>/dev/null
  cat "$folder/output.txt"

  reason=''
  if grep -q "ANR in $app" "$folder/logcat.txt"; then
    reason="The app stopped responding: $(grep -m1 -A3 "ANR in $app" "$folder/logcat.txt" | grep -m1 'Reason:' | sed 's/.*Reason: //')"
  elif grep -q "Process crashed" "$folder/output.txt" || grep -q "Process: $app, PID" "$folder/logcat.txt"; then
    reason="The app crashed: $(grep -m1 -A4 -E 'FATAL EXCEPTION|Fatal signal' "$folder/logcat.txt" | sed 's/^.*\(AndroidRuntime\|libc\) *: //' | tr '\n' ' ')"
  elif ! grep -q '^OK (1 test)' "$folder/output.txt"; then
    # The failure's message: what follows the "1) name(class)" line, up to the first stack frame.
    reason=$(awk '/^1\) / {on=1; next} on && /^[[:space:]]+at / {exit} on' "$folder/output.txt" | head -40)
    [ -n "$reason" ] || reason="The check did not finish: $(tail -5 "$folder/output.txt")"
  fi

  if [ -n "$reason" ]; then
    failed=$((failed + 1))
    adb pull /data/local/tmp/wayline-check.png "$folder/screenshot.png" >/dev/null 2>&1 || adb exec-out screencap -p >"$folder/screenshot.png"
    adb pull /data/local/tmp/wayline-check.mp4 "$folder/screen.mp4" >/dev/null 2>&1
    grep -A40 -E 'FATAL EXCEPTION|Fatal signal|ANR in ' "$folder/logcat.txt" | head -80
    message=${reason//'%'/'%25'}
    message=${message//$'\r'/}
    message=${message//$'\n'/'%0A'}
    echo "::error title=$name::${message:0:4000}"
    grep -E 'WaylineCheck|lowmemorykiller|am_kill|Process .* has died' "$folder/logcat.txt" | tail -25
    first=$(head -2 <<<"$reason" | tr '\n|' '  ')
    echo "| $name | **Failed:** ${first:0:300} |" >>$summary
  elif grep -q 'assumption failed' "$folder/logcat.txt"; then
    echo "| $name | Not run: $(grep -m1 -o 'AssumptionViolatedException: .*' "$folder/logcat.txt" | sed 's/.*Exception: //') |" >>$summary
    rm -rf "$folder"
  else
    echo "| $name | Passed |" >>$summary
    rm -rf "$folder"
  fi
  echo '::endgroup::'
done

cat $summary
[ -n "${GITHUB_STEP_SUMMARY:-}" ] && cat $summary >>"$GITHUB_STEP_SUMMARY"
if [ $failed -ne 0 ]; then
  echo "$failed checks failed."
  exit 1
fi
