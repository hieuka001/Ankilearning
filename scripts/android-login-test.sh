#!/usr/bin/env bash
# One-off login-flow probe for AnkiLearning Android 1.0.5, run inside the
# emulator by .github/workflows/android-login-test.yml. Kept as a real
# file (not inline in the workflow) because the emulator-runner action
# executes its `script:` input line-by-line in separate shells, which
# breaks variables and functions. Everything here is evidence capture:
# no step may fail the job, and NO Google credentials are ever entered —
# the probe stops at Google's sign-in screen.
set -x

EV="$GITHUB_WORKSPACE/evidence"
mkdir -p "$EV"
SUM="$EV/summary.txt"

note() { echo "$@" | tee -a "$SUM"; }

shot() { adb exec-out screencap -p > "$EV/$1" 2>/dev/null || true; }

dumpui() {
  local out="$1" i
  for i in 1 2 3; do
    if adb shell uiautomator dump "/sdcard/$out" >/dev/null 2>&1 \
       && adb pull "/sdcard/$out" "$EV/$out" >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
  true
}

center_of() {
  # $1 = dump file inside $EV, $2 = text needle.
  # Prints "x y" of the first node whose text/content-desc contains the
  # needle; returns 1 when there is no match.
  local line b
  line=$(sed 's/<node/\n<node/g' "$EV/$1" 2>/dev/null | grep -F "$2" | head -n 1 || true)
  [ -z "$line" ] && return 1
  b=$(printf '%s' "$line" | grep -o 'bounds="\[[0-9,]*\]\[[0-9,]*\]"' | head -n 1 || true)
  [ -z "$b" ] && return 1
  printf '%s' "$b" \
    | sed -E 's/.*\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\].*/\1 \2 \3 \4/' \
    | awk '{printf "%d %d", ($1+$3)/2, ($2+$4)/2}'
}

fgpkg() {
  adb shell dumpsys activity activities 2>/dev/null \
    | grep -E 'topResumedActivity|mResumedActivity' | head -n 1 || true
}

note "=== install ==="
adb install -r "$GITHUB_WORKSPACE/app.apk" 2>&1 | tee "$EV/install.txt" || true
adb shell pm list packages 2>/dev/null | grep -i ankilearning | tee -a "$EV/install.txt" || true

note "=== launch ==="
adb shell monkey -p com.hieuka001.ankilearning -c android.intent.category.LAUNCHER 1 2>&1 | tail -n 2 || true
sleep 5
adb shell pidof com.hieuka001.ankilearning >/dev/null 2>&1 \
  || adb shell am start -n com.hieuka001.ankilearning/.MainActivity || true
note "waiting 25s for the WebView to load the live page"
sleep 25
shot 01-login.png
# The WebView accessibility tree can lag behind the visual render: in
# run 47660780985 the first dump contained NO web nodes (all texts
# empty) while a dump ~10s later had the full tree, including the login
# button at bounds [41,483][279,528] on the 320x640 screen (center
# y = 505, ~79% of the height). Re-dump until the button shows up.
dumpui 01-window_dump.xml
for i in 1 2 3 4; do
  if center_of 01-window_dump.xml "Đăng nhập với Google" >/dev/null 2>&1; then
    note "login button present in dump attempt $i"
    break
  fi
  note "login button not in dump attempt $i; waiting 5s and re-dumping"
  sleep 5
  dumpui 01-window_dump.xml
done
note "foreground after launch: $(fgpkg)"

SIZE=$(adb shell wm size 2>/dev/null | grep -o '[0-9]*x[0-9]*' | head -n 1)
W=${SIZE%x*}; H=${SIZE#*x}
note "screen size: $SIZE"

note "=== tap the app's Google login button ==="
COORDS=$(center_of 01-window_dump.xml "Đăng nhập với Google") || COORDS=""
if [ -z "$COORDS" ]; then
  COORDS=$(center_of 01-window_dump.xml "Đăng nhập") || COORDS=""
fi
if [ -n "$COORDS" ]; then
  note "login button found via uiautomator at: $COORDS"
else
  COORDS="$((W/2)) $((H*79/100))"
  note "login button NOT in dump; fallback coords (button measured at ~79% height in run 47660780985): $COORDS"
fi
adb shell input tap $COORDS || true
sleep 10
shot 02-after-tap.png
dumpui 02-window_dump.xml
adb shell dumpsys activity activities > "$EV/02-dumpsys-activities.txt" 2>&1 || true
grep -i -A2 top "$EV/02-dumpsys-activities.txt" > "$EV/02-top.txt" || true
FG2=$(fgpkg)
note "foreground after tap: $FG2"

note "=== browser step (only if a browser came to the front) ==="
case "$FG2" in
  *ankilearning*)
    note "STILL INSIDE THE APP after tap - browser did not open; skipping browser step."
    ;;
  *)
    DUMP3="02-window_dump.xml"
    COORDS2=$(center_of "$DUMP3" "without an account") || COORDS2=""
    if [ -n "$COORDS2" ]; then
      note "Chrome first-run screen detected; tapping 'Use Chrome without an account' at $COORDS2"
      adb shell input tap $COORDS2 || true
      sleep 6
      shot 02b-after-fre.png
      dumpui 02b-window_dump.xml
      DUMP3="02b-window_dump.xml"
      note "foreground after first-run dismissal: $(fgpkg)"
    fi
    COORDS3=$(center_of "$DUMP3" "Đăng nhập với Google") || COORDS3=""
    if [ -z "$COORDS3" ]; then
      COORDS3=$(center_of "$DUMP3" "Đăng nhập") || COORDS3=""
    fi
    if [ -n "$COORDS3" ]; then
      note "desktop-auth page button found at $COORDS3; tapping it"
      adb shell input tap $COORDS3 || true
      sleep 10
    else
      note "no login button node found in browser dump $DUMP3 (browser may already be on Google, or page did not load)"
      sleep 2
    fi
    ;;
esac
shot 03-google.png
dumpui 03-window_dump.xml
adb shell dumpsys activity activities > "$EV/03-dumpsys-activities.txt" 2>&1 || true
note "foreground at end: $(fgpkg)"

note "=== logcat ==="
adb logcat -d 2>/dev/null | grep -iE 'ankilearning|tauri|chromium|webview|opener' | head -n 3000 > "$EV/logcat.txt" || true
adb logcat -d > "$EV/logcat-full.txt" 2>/dev/null || true
note "=== done ==="
exit 0
