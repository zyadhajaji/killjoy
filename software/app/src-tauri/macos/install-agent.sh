#!/bin/sh
# KILLJOY Free: installs or updates the lock service on macOS, then starts it.
# Run as root by the installer package (its postinstall script), from the app bundle:
#   install-agent.sh "<KILLJOY Free.app>/Contents/Resources/agent"
# The macOS counterpart of windows/install-agent.ps1. Removal is uninstall.sh.
set -eu

SOURCE="${1:?usage: install-agent.sh <folder with killjoy-agent>}"
LABEL="com.killjoy.agent"
PLIST="/Library/LaunchDaemons/$LABEL.plist"
DATA="/Library/Application Support/Killjoy"
BIN="$DATA/bin/killjoy-agent"
CFG="$DATA/killjoy.toml"
LOGS="/Library/Logs/Killjoy"
API="http://127.0.0.1:47600"

if [ "$(id -u)" != "0" ]; then
  echo "install-agent.sh must run as root." >&2
  exit 1
fi

# Stop a running copy before replacing its binary (update). The lock state is on disk and is
# applied again when the new copy starts.
if launchctl print "system/$LABEL" >/dev/null 2>&1; then
  launchctl bootout "system/$LABEL" >/dev/null 2>&1 || true
  i=0
  while [ $i -lt 20 ] && launchctl print "system/$LABEL" >/dev/null 2>&1; do
    sleep 0.25
    i=$((i + 1))
  done
fi

mkdir -p "$DATA/bin" "$LOGS"
cp -f "$SOURCE/killjoy-agent" "$BIN"
cp -f "$SOURCE/uninstall.sh" "$DATA/uninstall.sh"

if [ ! -f "$CFG" ]; then
  # Fresh install: bridge token from the OS random source. The MT5 bridge's InpToken must
  # match; the app shows it on the Connect screen.
  TOKEN="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  if [ "${#TOKEN}" != "32" ]; then
    echo "Could not generate the bridge token." >&2
    exit 1
  fi
  sed "s/change-me/$TOKEN/" "$SOURCE/killjoy.example.toml" > "$CFG"
fi

# Everyone can read the config (the app needs the token); only root can change rules or state.
chown -R root:wheel "$DATA" "$LOGS"
chmod 755 "$DATA" "$DATA/bin" "$BIN" "$DATA/uninstall.sh" "$LOGS"
chmod 644 "$CFG"

if ! "$BIN" check --config "$CFG"; then
  echo "Config check failed; the lock service was not installed." >&2
  exit 1
fi

cp -f "$SOURCE/$LABEL.plist" "$PLIST"
chown root:wheel "$PLIST"
chmod 644 "$PLIST"

launchctl enable "system/$LABEL" >/dev/null 2>&1 || true
if ! launchctl bootstrap system "$PLIST"; then
  echo "Could not register the lock service with launchd." >&2
  exit 3
fi

# Started by RunAtLoad. Wait until the local API answers.
i=0
while [ $i -lt 40 ]; do
  if curl -fs -m 2 "$API/v1/edition" >/dev/null 2>&1; then
    exit 0
  fi
  sleep 0.5
  i=$((i + 1))
done
echo "The KILLJOY lock service did not start. See $LOGS/agent.log." >&2
exit 4
