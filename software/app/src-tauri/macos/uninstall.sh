#!/bin/sh
# KILLJOY Free: removes the app and the lock service from this Mac.
#   sudo "/Library/Application Support/Killjoy/uninstall.sh"
# Refuses while a lock is running; it works again after the day reset.
# Your config, rules and history in /Library/Application Support/Killjoy are kept.
set -u

LABEL="com.killjoy.agent"
PLIST="/Library/LaunchDaemons/$LABEL.plist"
DATA="/Library/Application Support/Killjoy"
APP="/Applications/KILLJOY Free.app"
API="http://127.0.0.1:47600"

if [ "$(id -u)" != "0" ]; then
  echo "Run this with sudo:  sudo \"$DATA/uninstall.sh\"" >&2
  exit 1
fi

# An install that was never set up (no sealed rules) is always removable.
if [ -f "$DATA/rulebook.json" ]; then
  STATE="$(curl -fs -m 3 "$API/v1/state" 2>/dev/null || true)"
  if [ -z "$STATE" ] && [ -f "$DATA/state.json" ]; then
    STATE="$(tr -d ' \n\r\t' < "$DATA/state.json")"
  fi
  case "$STATE" in
    *'"locked":true'*)
      echo "KILLJOY is locked right now. You can uninstall after the day reset." >&2
      exit 2
      ;;
  esac
fi

pkill -x killjoy-app >/dev/null 2>&1 || true
launchctl bootout "system/$LABEL" >/dev/null 2>&1 || true
i=0
while [ $i -lt 20 ] && launchctl print "system/$LABEL" >/dev/null 2>&1; do
  sleep 0.25
  i=$((i + 1))
done
if launchctl print "system/$LABEL" >/dev/null 2>&1; then
  echo "Could not stop the KILLJOY lock service." >&2
  exit 3
fi

rm -f "$PLIST"
rm -rf "$DATA/bin" "$APP"
pkgutil --forget com.killjoy.free >/dev/null 2>&1 || true
rm -f "$DATA/uninstall.sh"
echo "KILLJOY was removed. Your rules and history are still in $DATA."
exit 0
