#!/usr/bin/env bash
# Message notifications on an emulator with Google's real push service: the app gets an address, two
# messages shaped like Instagram's are sent to it (web-push, both encodings), then one while the app is
# closed, and a tap on that one has to open its chat. Run by .github/workflows/android-check.yml.
set -x
OUT=${OUT:-shots}; mkdir -p "$OUT"
PKG=com.yali.socialsdetox
ok=0
adb install -r -g app/build/outputs/apk/debug/app-debug.apk || exit 1
adb install -r -g app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk || exit 1
KEY=$(node ci/push-send.js key)
# a fresh emulator introduces itself to Google in its first minutes, and addresses from before that don't last
adb shell am broadcast -a android.server.checkin.CHECKIN com.google.android.gms >/dev/null
sleep 90
adb shell am instrument -w -e key "$KEY" $PKG.test/androidx.test.runner.AndroidJUnitRunner > "$OUT/test.txt" 2>&1 &
TEST=$!
for i in $(seq 1 500); do
  adb exec-out run-as $PKG cat files/address.json > /tmp/address.json 2>/dev/null
  grep -q '"endpoint"' /tmp/address.json && break
  kill -0 $TEST 2>/dev/null || break
  sleep 1
done
{ set +x; } 2>/dev/null   # (the address stays out of the log)
node ci/push-send.js send /tmp/address.json aesgcm "first, in the old encoding 🙂"
sleep 3
node ci/push-send.js send /tmp/address.json aes128gcm "second, in the new one"
set -x
wait $TEST
cat "$OUT/test.txt"
grep -q "^OK (" "$OUT/test.txt" || ok=1

# closed: opened once (Android sends nothing to an app that has never been opened), left, and ended
adb logcat -c
adb shell am start -W -n $PKG/.MainActivity
sleep 15
adb shell input keyevent KEYCODE_HOME
sleep 8
adb shell am kill $PKG
sleep 2
adb shell pidof $PKG && { echo "still running"; adb shell am kill $PKG; sleep 5; }
adb shell pidof $PKG || echo "the app is closed"
node ci/push-send.js send /tmp/address.json aesgcm "third, while the app is closed"
for i in $(seq 1 60); do adb shell dumpsys notification --noredact | grep -q "third, while the app is closed" && break; sleep 1; done
adb shell dumpsys notification --noredact | grep -q "third, while the app is closed" && echo "came while closed" || { echo "FAILED: nothing came while closed"; ok=1; }
adb shell cmd statusbar expand-notifications
sleep 4
adb exec-out screencap -p > "$OUT/push-1-shade.png"
adb shell dumpsys notification --noredact | grep -iE "isConversation|shortcutInfo|mShortcutInfo" | cut -c1-160 | head -5
adb shell uiautomator dump /sdcard/ui.xml >/dev/null; adb exec-out cat /sdcard/ui.xml > /tmp/ui.xml
SPOT=$(python3 - <<'P'
import re
s = open('/tmp/ui.xml', encoding='utf-8', errors='replace').read()
for word in ('third, while', 'maya_c', 'Maya'):
    m = re.search(r'<node[^>]*text="[^"]*' + word + r'[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', s)
    if m:
        a, b, c, d = map(int, m.groups()); print((a + c) // 2, (b + d) // 2); break
P
)
echo "tapping at: $SPOT"
[ -n "$SPOT" ] && adb shell input tap $SPOT
sleep 20
adb exec-out screencap -p > "$OUT/push-2-tapped.png"
adb logcat -c
adb shell am start -a android.intent.action.VIEW -d "socials://diagnostics" $PKG
for i in $(seq 1 20); do sleep 1; adb logcat -d -s SocialsDiag:I | grep -q "\[end\]" && break; done
adb logcat -d -s SocialsDiag:I | sed -E 's/^.*SocialsDiag: \[[0-9]+\] //' > "$OUT/push-diagnostics.txt"
sed -n '/Instagram: /p;/message notifications/,/^$/p' "$OUT/push-diagnostics.txt" | head -40
grep -q "104500000000001" "$OUT/push-diagnostics.txt" && echo "the tap opened the chat's address" || { echo "FAILED: the tap didn't open the chat"; ok=1; }
adb logcat -d -b crash > "$OUT/crash.txt"; grep -q "$PKG" "$OUT/crash.txt" && { cat "$OUT/crash.txt" | head -40; ok=1; }
exit $ok
