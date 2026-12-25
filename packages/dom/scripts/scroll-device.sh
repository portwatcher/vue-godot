#!/bin/bash
# The list of `bench/scroll.ts` on a device: the tests that the app makes itself, then real fingers through the input of
# the system. Also the same page in Chrome with the same fingers. The times are those of the display.
#   bash scroll-device.sh <serial> <apk> <folder for the results> [scroll.html]
# It installs and removes only org.vuegodot.scrollbench. It reads only the log of that app.
[ -n "$3" ] || { sed -n '4p' "$0"; exit 1; }
APP=org.vuegodot.scrollbench; APK=$2; OUT=$3; HTML=$4; HERE=$(cd "$(dirname "$0")" && pwd)
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
adb() { perl -e 'alarm shift; exec @ARGV' 60 "$SDK/platform-tools/adb" -s "$SERIAL" "$@" < /dev/null; }
SERIAL=$1
[ "$(adb get-state 2>/dev/null)" = device ] || { echo "This device is not connected"; exit 1; }
if adb shell pm path $APP | grep -q package; then echo "$APP is installed already: remove it first"; exit 1; fi
mkdir -p "$OUT"
server=
end() { [ -n "$server" ] && kill "$server" 2>/dev/null; adb reverse --remove tcp:8917 > /dev/null 2>&1; adb uninstall $APP > /dev/null 2>&1; }
trap end EXIT
read -r W H <<< "$(adb shell wm size | tail -1 | tr -d '\r' | sed 's/.*: //; s/x/ /')"

# Three slow drags and six flings. After each one the system tells when each picture of the layer was on the display.
fingers() { # name
  local layer x=$((W / 3)) low=$((H * 80 / 100)) high=$((H * 35 / 100)) n
  layer=$(adb shell dumpsys SurfaceFlinger --list | tr -d '\r' | sed -E 's/^RequestedLayerState\{//; s/ (parentId|z)=.*//; s/\}$//' | grep -E "$2" | tail -1)
  echo "layer $layer" > "$OUT/$1.txt"
  for n in 1 2 3; do
    adb shell "dumpsys SurfaceFlinger --latency-clear '$layer'; input swipe $x $low $x $high 1500; dumpsys SurfaceFlinger --latency '$layer'" | sed "s/^/drag$n /" >> "$OUT/$1.txt"
  done
  for n in 1 2 3 4 5 6; do
    adb shell "dumpsys SurfaceFlinger --latency-clear '$layer'; input swipe $x $low $x $high 90; sleep 1.4; dumpsys SurfaceFlinger --latency '$layer'" | sed "s/^/fling$n /" >> "$OUT/$1.txt"
  done
}

adb install -r "$APK" > /dev/null || { echo "install failed"; exit 1; }
activity=$(adb shell cmd package resolve-activity --brief $APP | tr -d '\r' | tail -1)
since=$(adb shell date '+%m-%d\ %H:%M:%S.000' | tr -d '\r')
log() { adb logcat -d -v raw -T "$since" -s godot:V | tr -d '\r' | sed -n 's/.*\(\[scroll\] \)/\1/p'; }
adb shell am start -n "$activity" > /dev/null
done_=" "
for _ in $(seq 1 200); do
  sleep 1; now=$(log)
  for name in $(echo "$now" | sed -n 's/^\[scroll\] hold //p'); do
    case "$done_" in *" $name "*) ;; *) done_="$done_$name "; echo "fingers on $name"; fingers "$name" "SurfaceView.*$APP.*BLAST";; esac
  done
  echo "$now" | grep -q '^\[scroll\] end' && break
done
log > "$OUT/app.log"
grep -q '^\[scroll\] end' "$OUT/app.log" || echo "The app did not end"

if [ -n "$HTML" ]; then
  (cd "$(dirname "$HTML")" && exec python3 -m http.server 8917 --bind 127.0.0.1 > /dev/null 2>&1) & server=$!
  adb reverse tcp:8917 tcp:8917 > /dev/null
  for mode in all rows cells; do
    adb shell am start -a android.intent.action.VIEW -d "http://127.0.0.1:8917/$(basename "$HTML")?mode=$mode" com.android.chrome > /dev/null
    sleep 14
    fingers "chrome-$mode" 'com.android.chrome.*ChildSurface'
  done
fi
node "$HERE/scroll-sum.mjs" "$OUT"
