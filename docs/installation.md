# Installation

KILLJOY has two parts: the **app** (the window you look at) and the **lock service** (a background
service that watches your account, closes trading apps and blocks trading sites). The installer sets
up both. Everything stays on your computer.

| | Windows | macOS |
|---|---|---|
| Download | [KILLJOY-Setup.exe](https://github.com/zyadhajaji/killjoy/releases/latest/download/KILLJOY-Setup.exe) | [KILLJOY.pkg](https://github.com/zyadhajaji/killjoy/releases/latest/download/KILLJOY.pkg) |
| Requirements | Windows 10 or 11 | macOS 10.15 or later, Apple silicon or Intel |
| Needs | Administrator rights | An administrator password |

Checksums for every file are in `SHA256SUMS.txt` on the
[release page](https://github.com/zyadhajaji/killjoy/releases/latest).

## Windows

1. Download **KILLJOY-Setup.exe** and run it. Accept the elevation prompt.
2. Open **KILLJOY Free** from the Start menu.
3. Seal your rules on the **Rules** tab, then connect MetaTrader 5 on the **Connect** tab
   ([mt5-setup.md](mt5-setup.md)).

What the installer does:

- Installs the app to `C:\Program Files\KILLJOY Free` and the lock service to
  `C:\Program Files\Killjoy\agent`.
- Creates `C:\ProgramData\Killjoy\killjoy.toml` with a random bridge token. Standard users can read
  the folder; only administrators can change it.
- Registers the `KilljoyAgent` service (automatic start, restarts itself) and starts it.

To uninstall, use **Settings, Apps, Installed apps**. Your config, rules and history in
`C:\ProgramData\Killjoy` are kept.

## macOS

1. Download **KILLJOY.pkg** and open it. Follow the installer and enter your password when asked.
2. Open **KILLJOY Free** from Applications or Launchpad.
3. Seal your rules on the **Rules** tab, then connect MetaTrader 5 on the **Connect** tab
   ([mt5-setup.md](mt5-setup.md#macos)).

If macOS says it can't verify the developer, right-click (or Control-click) `KILLJOY.pkg` and choose
**Open**. On macOS 15 or later, open **System Settings, Privacy & Security**, scroll to the message
about KILLJOY.pkg and click **Open Anyway**.

macOS may show a "Background Items Added" notification for KILLJOY. That is the lock service. Leave it
switched on under **System Settings, General, Login Items**, otherwise the lock cannot run.

What the installer does:

- Puts **KILLJOY Free** in `/Applications`.
- Installs the lock service to `/Library/Application Support/Killjoy/bin/killjoy-agent`.
- Creates `/Library/Application Support/Killjoy/killjoy.toml` with a random bridge token. Every user
  can read it; only root can change it.
- Registers the service with launchd (`/Library/LaunchDaemons/com.killjoy.agent.plist`). It starts at
  boot and is restarted if it stops.
- Checks that the service answers on `http://127.0.0.1:47600` before the installer finishes.

To uninstall, run this in Terminal:

```bash
sudo "/Library/Application Support/Killjoy/uninstall.sh"
```

It removes the app and the lock service. Your config, rules and history in
`/Library/Application Support/Killjoy` are kept. To remove those too, delete that folder and
`/Library/Logs/Killjoy` afterwards.

## Where things live

| What | Windows | macOS |
|---|---|---|
| Config and bridge token | `C:\ProgramData\Killjoy\killjoy.toml` | `/Library/Application Support/Killjoy/killjoy.toml` |
| Rules, lock state, history | `C:\ProgramData\Killjoy` | `/Library/Application Support/Killjoy` |
| Service log | `C:\ProgramData\Killjoy\agent.log` | `/Library/Logs/Killjoy/agent.log` |
| Lock service | `KilljoyAgent` (Windows service) | `com.killjoy.agent` (launchd) |
| Site block | `C:\Windows\System32\drivers\etc\hosts` | `/etc/hosts` |

## Updating

Run the new installer over the old one. The config, the bridge token, your sealed rules and your
history are kept. A running lock stays in place through the update.

## Uninstalling while locked

The uninstaller refuses while a rule lock is running and says "KILLJOY is locked right now. You can
uninstall after the day reset." An install that was never set up (no sealed rules) can always be
removed. See [troubleshooting.md](troubleshooting.md#locked-and-cannot-uninstall).

## Check that it works

```bash
curl http://127.0.0.1:47600/v1/state
```

A JSON answer means the lock service is running. The app shows the same thing in the status pill at
the top right. If something is off, see [troubleshooting.md](troubleshooting.md).
