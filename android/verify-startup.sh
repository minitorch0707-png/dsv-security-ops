#!/usr/bin/env bash
set -euo pipefail

adb install android-download/DSV-Security-Operations-Android.apk
adb shell am start -W -n com.dsv.securityops/.MainActivity
for attempt in {1..10}; do
  adb shell uiautomator dump /sdcard/dsv-window.xml >/dev/null
  if adb shell cat /sdcard/dsv-window.xml | grep -q 'text="Briefing"'; then
    exit 0
  fi
  sleep 2
done
adb shell cat /sdcard/dsv-window.xml
adb logcat -d -s AndroidRuntime chromium
exit 1
