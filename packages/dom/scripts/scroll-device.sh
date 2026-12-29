#!/bin/bash
# The list of `bench/scroll.ts` on a device: the tests that the app makes itself, then real fingers through the input of
# the system. On an emulator also the same page in Chrome with the same fingers. The times are those of the display.
#   bash scroll-device.sh <serial> <apk> <folder for the results> [scroll.html]
# With REACT_NATIVE=<apk of scripts/bench-react-native-build.mjs> also the same lists there. PICTURES=<folder> has their
# pictures: `node scripts/scroll.mjs` leaves them in `scroll-pictures`, in the folder of its project for user data.
# It installs and removes only org.vuegodot.scrollbench and org.vuegodot.race.reactnative. It reads only the log of that app. Before each finger it looks
# whether the app is in front, and ends if not: a call or another app never gets a finger.
[ -n "$3" ] || { sed -n '4p' "$0"; exit 1; }
[ -z "$REACT_NATIVE" ] || [ -d "$PICTURES" ] || { echo "PICTURES has to be the folder with the pictures"; exit 1; }
APP=org.vuegodot.scrollbench; APK=$2; OUT=$3; HTML=$4; RIVAL=org.vuegodot.race.reactnative; HERE=$(cd "$(dirname "$0")" && pwd)
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
adb() { perl -e 'alarm shift; exec @ARGV' 60 "$SDK/platform-tools/adb" -s "$SERIAL" "$@" < /dev/null; }
SERIAL=$1
case "$HTML:$SERIAL" in :*|*:emulator-*) ;; *) echo "The page in Chrome is only for an emulator: on a phone it is the browser of its owner"; exit 1;; esac
[ "$(adb get-state 2>/dev/null)" = device ] || { echo "This device is not connected"; exit 1; }
for app in $APP ${REACT_NATIVE:+$RIVAL}; do
  if adb shell pm path $app | grep -q package; then echo "$app is installed already: remove it first"; exit 1; fi
done
mkdir -p "$OUT"
server=
end() { [ -n "$server" ] && kill "$server" 2>/dev/null; adb reverse --remove tcp:8917 > /dev/null 2>&1; adb uninstall $APP > /dev/null 2>&1; [ -z "$REACT_NATIVE" ] || adb uninstall $RIVAL > /dev/null 2>&1; }
trap end EXIT
read -r W H <<< "$(adb shell wm size | tail -1 | tr -d '\r' | sed 's/.*: //; s/x/ /')"

# Three slow drags and six flings. After each one the system tells when each picture of the layer was on the display.
swipe() { # package, layer, name of the finger, file, duration, wait
  local out
  out=$(adb shell "if dumpsys activity activities | grep ResumedActivity | grep '$1/' > /dev/null; then dumpsys SurfaceFlinger --latency-clear '$2'; input swipe $X $LOW $X $HIGH $5; sleep $6; dumpsys SurfaceFlinger --latency '$2'; else echo NOT_IN_FRONT; fi")
  case "$out" in ''|*NOT_IN_FRONT*) echo "$1 is not in front: stopped before $3"; exit 1;; esac
  echo "$out" | sed "s/^/$3 /" >> "$4"
}
X=$((W / 3)); LOW=$((H * 80 / 100)); HIGH=$((H * 35 / 100))
fingers() { # name, pattern of the layer, package, number of flings
  local layer= n one time newest=-1
  # Chrome keeps layers of earlier pages: the one with the newest picture counts.
  while read -r one; do
    time=$(adb shell "dumpsys SurfaceFlinger --latency '$one'" | tr -d '\r' | awk 'NF == 3 && $2 < 9e18 && $2 > m { m = $2 } END { printf "%.0f", m / 1000 }')
    [ -n "$one" ] && [ "${time:-0}" -ge "$newest" ] && { newest=${time:-0}; layer=$one; }
  done <<< "$(adb shell dumpsys SurfaceFlinger --list | tr -d '\r' | sed -E 's/^RequestedLayerState\{//; s/ (parentId|z)=.*//; s/\}$//' | grep -E "$2")"
  if [ -z "$layer" ]; then
    echo "No layer for $1: the display times cannot be read. Layers of $3:"
    adb shell dumpsys SurfaceFlinger --list | tr -d '\r' | grep -F "$3" || echo "(none)"
    log > "$OUT/app.log"
    exit 1
  fi
  echo "layer $layer" > "$OUT/$1.txt"
  for n in 1 2 3; do
    swipe "$3" "$layer" "drag$n" "$OUT/$1.txt" 1500 0
  done
  for n in $(seq 1 "${4:-6}"); do
    swipe "$3" "$layer" "fling$n" "$OUT/$1.txt" 90 1.4
  done
}

adb install -r "$APK" > /dev/null || { echo "install failed"; exit 1; }
activity=$(adb shell cmd package resolve-activity --brief $APP | tr -d '\r' | tail -1)
since=$(adb shell date '+%m-%d\ %H:%M:%S.000' | tr -d '\r')
log() { adb logcat -d -v raw -T "$since" -s godot:V | tr -d '\r' | sed -n 's/.*\(\[scroll\] \)/\1/p'; }
adb shell am start -n "$activity" > /dev/null
# Android 11 names the layer of the app without BLAST. Its background has a name that only ends like that.
LAYER="SurfaceView.*$APP.*BLAST|^SurfaceView - $APP/"
done_=" "
for _ in $(seq 1 200); do
  sleep 1; now=$(log)
  for name in $(echo "$now" | sed -n 's/^\[scroll\] hold //p'); do
    case "$done_" in *" $name "*) ;; *) done_="$done_$name "; echo "fingers on $name"; fingers "$name" "$LAYER" $APP;; esac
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
    fingers "chrome-$mode" 'com.android.chrome.*ChildSurface' com.android.chrome
  done
fi
if [ -n "$REACT_NATIVE" ]; then
  adb shell am force-stop $APP
  adb install -r "$REACT_NATIVE" > /dev/null || { echo "install failed"; exit 1; }
  files=/sdcard/Android/data/$RIVAL/files
  adb shell mkdir -p $files; adb push "$PICTURES" $files/ > /dev/null
  for mode in all rows cells; do
    adb shell am force-stop $RIVAL
    adb shell "am start -n $RIVAL/.MainActivity --es config '{\"scroll\":\"$mode\",\"pictures\":\"file://$files/$(basename "$PICTURES")\"}'" > /dev/null
    sleep 5
    # The fifth fling reaches the end of `rows`. There React Native draws nothing, which is not a dropped picture.
    fingers "react-native-$mode" "^$RIVAL/.*MainActivity" $RIVAL "$([ $mode = rows ] && echo 4)"
  done
fi
node "$HERE/scroll-sum.mjs" "$OUT"
