#!/usr/bin/env bash
# One-off login-flow probe for AnkiLearning Android 1.0.6, run inside the
# emulator by .github/workflows/android-login-test.yml. Kept as a real
# file (not inline in the workflow) because the emulator-runner action
# executes its `script:` input line-by-line in separate shells, which
# breaks variables and functions. Everything here is evidence capture:
# no step may fail the job, and NO Google credentials are ever entered —
# the probe stops at Google's sign-in screen.
#
# Iteration history:
# - run 47660780985: fallback tap at 60% height hit body text (the real
#   button sits at ~79%); inconclusive.
# - run 47661157293: tap landed dead-center on the real button (found
#   via uiautomator at 160,505) yet NO browser activity was ever started
#   and the login page never changed. Chrome IS installed in the image.
# - this run adds: rapid screenshots after the tap (catch transient
#   toasts/dialogs), a second tap attempt (in case the first tap only
#   focuses the translated WebView), and a CONTROL test that fires the
#   desktop-auth VIEW intent directly through adb — separating "the app
#   never fired an intent" from "this emulator cannot open a browser".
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

find_login_button() {
  # $1 = dump file; echoes coords or nothing
  local c
  c=$(center_of "$1" "Đăng nhập với Google") || c=""
  if [ -z "$c" ]; then
    c=$(center_of "$1" "Đăng nhập") || c=""
  fi
  printf '%s' "$c"
}

note "=== install ==="
adb install -r "$GITHUB_WORKSPACE/app.apk" 2>&1 | tee "$EV/install.txt" || true
adb shell pm list packages 2>/dev/null | grep -i ankilearning | tee -a "$EV/install.txt" || true

note "=== browsers present in this image ==="
{
  adb shell pm list packages 2>/dev/null | grep -iE 'chrome|browser' || true
  echo "--- VIEW intent resolution for an https URL:"
  adb shell cmd package query-activities --brief -a android.intent.action.VIEW -d "https://example.com" 2>&1 || true
} > "$EV/browsers.txt" 2>&1

note "=== launch ==="
adb shell monkey -p com.hieuka001.ankilearning -c android.intent.category.LAUNCHER 1 2>&1 | tail -n 2 || true
sleep 5
adb shell pidof com.hieuka001.ankilearning >/dev/null 2>&1 \
  || adb shell am start -n com.hieuka001.ankilearning/.MainActivity || true
note "waiting 25s for the WebView to load the live page"
sleep 25
shot 01-login.png
# The WebView accessibility tree can lag behind the visual render (run
# 47660780985: first dump had no web nodes, a later one had the button).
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

note "=== tap #1 on the app's Google login button ==="
COORDS=$(find_login_button 01-window_dump.xml)
if [ -n "$COORDS" ]; then
  note "login button found via uiautomator at: $COORDS"
else
  COORDS="$((W/2)) $((H*79/100))"
  note "login button NOT in dump; fallback coords (button measured at ~79% height): $COORDS"
fi
adb shell input tap $COORDS || true
sleep 2
shot 02a-after-tap-2s.png
sleep 3
shot 02b-after-tap-5s.png
sleep 5
shot 02-after-tap.png
dumpui 02-window_dump.xml
adb shell dumpsys activity activities > "$EV/02-dumpsys-activities.txt" 2>&1 || true
grep -i -A2 top "$EV/02-dumpsys-activities.txt" > "$EV/02-top.txt" || true
FG2=$(fgpkg)
note "foreground after tap #1: $FG2"
LASTDUMP="02-window_dump.xml"

case "$FG2" in
  *ankilearning*)
    note "=== tap #2 (first tap may only have focused the WebView) ==="
    dumpui 02c-window_dump.xml
    COORDS_B=$(find_login_button 02c-window_dump.xml)
    if [ -z "$COORDS_B" ]; then COORDS_B="$COORDS"; fi
    note "second tap at: $COORDS_B"
    adb shell input tap $COORDS_B || true
    sleep 10
    shot 02d-after-second-tap.png
    dumpui 02d-window_dump.xml
    FG2=$(fgpkg)
    note "foreground after tap #2: $FG2"
    LASTDUMP="02d-window_dump.xml"
    ;;
esac

note "=== browser step (only if a browser came to the front) ==="
case "$FG2" in
  *ankilearning*)
    note "STILL INSIDE THE APP after both taps - browser did not open; skipping browser step."
    ;;
  *)
    DUMP3="$LASTDUMP"
    # Chrome stacks first-run promos on a fresh profile (welcome screen,
    # then a notifications promo, ...). Dismiss them one by one: each
    # round re-dumps and taps whichever known dismiss control is present.
    for round in 1 2 3 4; do
      CDISMISS=$(center_of "$DUMP3" "without an account") || CDISMISS=""
      if [ -z "$CDISMISS" ]; then
        CDISMISS=$(center_of "$DUMP3" "No thanks") || CDISMISS=""
      fi
      if [ -z "$CDISMISS" ]; then
        note "no Chrome promo dismiss control in $DUMP3 (round $round); assuming the real page is showing"
        break
      fi
      note "Chrome promo detected (round $round); tapping dismiss control at $CDISMISS"
      adb shell input tap $CDISMISS || true
      sleep 5
      shot "02e-after-promo-$round.png"
      dumpui "02e-promo-$round-window_dump.xml"
      DUMP3="02e-promo-$round-window_dump.xml"
      note "foreground after promo dismissal round $round: $(fgpkg)"
    done
    COORDS3=""
    for wait_i in 1 2 3 4 5 6; do
      COORDS3=$(find_login_button "$DUMP3")
      if [ -n "$COORDS3" ]; then
        note "desktop-auth page button found in $DUMP3 at $COORDS3"
        break
      fi
      note "desktop-auth button not in $DUMP3 yet (attempt $wait_i); waiting 5s for the page and re-dumping"
      sleep 5
      dumpui "02f-browser-$wait_i-window_dump.xml"
      DUMP3="02f-browser-$wait_i-window_dump.xml"
    done
    if [ -n "$COORDS3" ]; then
      note "tapping the desktop-auth page button at $COORDS3"
      adb shell input tap $COORDS3 || true
      sleep 10
    else
      note "no login button node found after waiting (browser may already be on Google, or page did not load)"
      sleep 2
    fi
    ;;
esac
shot 03-google.png
dumpui 03-window_dump.xml
adb shell dumpsys activity activities > "$EV/03-dumpsys-activities.txt" 2>&1 || true
note "foreground at end: $(fgpkg)"

note "=== control test: fire the desktop-auth VIEW intent directly via adb ==="
adb shell am start -a android.intent.action.VIEW -d "https://learning-with-trunghieu.vercel.app/desktop-auth" 2>&1 | tee -a "$SUM" || true
sleep 8
shot 04-control.png
dumpui 04-window_dump.xml
note "foreground after control intent: $(fgpkg)"

note "=== logcat ==="
adb logcat -d 2>/dev/null | grep -iE 'ankilearning|tauri|chromium|webview|opener' | head -n 3000 > "$EV/logcat.txt" || true
adb logcat -d > "$EV/logcat-full.txt" 2>/dev/null || true
note "=== done ==="
exit 0
