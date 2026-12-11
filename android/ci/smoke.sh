#!/usr/bin/env bash
# Emulator check: install the APK, open each site, take screenshots, collect the log and the
# app's diagnostics. Run by .github/workflows/android-check.yml inside the emulator runner.
set -x
OUT=shots
mkdir -p "$OUT"
PKG=com.yali.socialsdetox
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }
diag() {
  adb logcat -c
  adb shell am start -a android.intent.action.VIEW -d "socials://diagnostics" $PKG
  for i in $(seq 1 20); do sleep 1; adb logcat -d -s SocialsDiag:I | grep -q "\[end\]" && break; done
  adb logcat -d -s SocialsDiag:I | sed -E 's/^.*SocialsDiag: \[[0-9]+\] //' | grep -v '\[end\]' > "$OUT/$1-diagnostics.txt"
}
open_url() { adb shell am start -a android.intent.action.VIEW -d "$1" $PKG; }

adb install -r -g app.apk || exit 1
adb logcat -c
adb shell am start -n $PKG/.MainActivity
sleep 12
shot 01-home

open_url "https://m.youtube.com/"
sleep 30
shot 02-youtube
adb shell input swipe 540 1600 540 600 400
sleep 4
shot 03-youtube-scrolled
diag 03-youtube

# a Shorts link opens as a normal video; Back on a playing video shrinks it into the mini player
open_url "https://m.youtube.com/shorts/aqz-KE-bpKQ"
sleep 25
shot 04-youtube-short-link
adb shell input keyevent KEYCODE_BACK
sleep 8
shot 04b-mini-player
diag 04b-mini-player

# the dock: swipe in from the right edge, around the middle
adb shell input swipe 1075 1200 650 1200 250
sleep 2
shot 04c-dock
adb shell input keyevent KEYCODE_BACK
sleep 1

open_url "https://www.instagram.com/"
sleep 25
shot 05-instagram
diag 05-instagram

open_url "https://m.facebook.com/"
sleep 25
shot 06-facebook

adb shell input keyevent KEYCODE_BACK
sleep 3
shot 07-after-back
adb shell input keyevent KEYCODE_BACK
sleep 3
shot 08-after-back-2

adb logcat -d > "$OUT/logcat-all.txt"
grep -E "AndroidRuntime|FATAL|chromium|SocialsDiag|$PKG" "$OUT/logcat-all.txt" | tail -400 > "$OUT/logcat.txt" || true
pidof_out=$(adb shell pidof $PKG); echo "app process: ${pidof_out:-not running}" > "$OUT/process.txt"
exit 0
