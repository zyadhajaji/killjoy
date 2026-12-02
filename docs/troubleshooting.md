# Troubleshooting

Useful locations and commands:

| What | Where |
|---|---|
| Service name | `KilljoyAgent` |
| Config and bridge token | `C:\ProgramData\Killjoy\killjoy.toml` |
| Agent log | `C:\ProgramData\Killjoy\agent.log` |
| Lock state | `C:\ProgramData\Killjoy\state.json` |
| Quick health check | `curl http://127.0.0.1:47600/v1/state` |

Service commands (run in an elevated PowerShell or Command Prompt):

```
sc query KilljoyAgent
sc start KilljoyAgent
```

The paths and commands on this page are for Windows. On a Mac the same advice applies with the
locations and commands in [macOS](#macos).

## Quick index

- [The app shows OFFLINE](#the-app-shows-offline)
- [The service is not running](#the-service-is-not-running)
- [MT5 is not reporting](#mt5-is-not-reporting)
- [Token mismatch](#token-mismatch)
- [Locked and cannot uninstall](#locked-and-cannot-uninstall)
- [The app says LOCKED and I do not know why](#the-app-says-locked-and-i-do-not-know-why)
- [Sites or apps are not blocked, or are still blocked](#sites-or-apps-are-not-blocked-or-are-still-blocked)
- [Positions were or were not closed](#positions-were-or-were-not-closed)
- [Cannot seal rules](#cannot-seal-rules)
- [SmartScreen and Smart App Control](#smartscreen-and-smart-app-control)
- [macOS](#macos)

## The app shows OFFLINE

OFFLINE means the app could not reach the agent's HTTP server at `127.0.0.1:47600`. The app does no locking
itself: the agent is a separate service. Check these in order:

1. Is the service running? `sc query KilljoyAgent` should say `RUNNING`. If not, see
   [The service is not running](#the-service-is-not-running).
2. Open `http://127.0.0.1:47600/v1/state` in a browser. A JSON answer means the server is up and the
   problem is in the app. Press the retry button, then restart the app.
3. Is `[bridge] http_addr` in `killjoy.toml` changed or empty? An empty value turns the HTTP server off.
   The app falls back to `127.0.0.1:47600` when it is empty, so an empty value always looks OFFLINE. Set
   it back to `127.0.0.1:47600` and restart the service.
4. Is another program using port 47600? If the agent cannot bind the address it logs the error and stops.
   Look in `agent.log` for a line starting `bind`. Free the port or choose another address in
   `http_addr`. Remember to use the same address in the MT5 bridge (`InpAgentUrl`) if you use HTTP.
5. Is `killjoy.toml` readable? A normal user needs read access to the folder to get the token and the
   address.

Being OFFLINE does not unlock anything. A persisted lock is re-applied when the service comes back.

## The service is not running

1. Try `sc start KilljoyAgent` from an elevated prompt.
2. Read the end of `C:\ProgramData\Killjoy\agent.log`.
3. Validate the config:

   ```
   "C:\Program Files\Killjoy\agent\killjoy-agent.exe" check --config C:\ProgramData\Killjoy\killjoy.toml
   ```

   It prints `config OK` or the parse error. At most 6 ticker symbols are allowed and a pairing key, if set,
   must be valid hex of at least 16 bytes.
4. If the installer reported "The KILLJOY lock service didn't start", reinstall. The service is set to
   start automatically and to restart itself on failure.

The agent restarts automatically if it is killed, and it refuses a Stop request while a rule lock is active.

## MT5 is not reporting

Symptoms: no account on the **Connect** screen, "NOT REPORTING" on **Today**, or the chart says
`desktop agent not reachable`.

1. Is the EA on a chart, and is **Algo Trading** on? Look at the **Experts** tab in MT5.
2. Was it compiled? The bundled file is `KilljoyBridge.mq5` source. It has to be compiled in MetaEditor
   (F7) first.
3. Is the agent running? The EA reads `killjoy_lock.json` from `Common\Files`, which the agent rewrites
   about once a second. If it is older than 30 seconds the EA treats the agent as gone.
4. Does the agent scan the right folder? It looks in
   `AppData\Roaming\MetaQuotes\Terminal\Common\Files` of every user profile on the system drive. For other
   locations set `mt5_common_dirs` in `[bridge]`.
5. HTTP transport only: the URL must be on the allow list under **Tools, Options, Expert Advisors**.
6. A report counts only while it is fresh (`bridge_stale_s`, default 20 seconds).

More detail and a symptom table are in [mt5-setup.md](mt5-setup.md#troubleshooting). If
`require_mt5_bridge = true`, MT5 without a reporting bridge is closed after about 90 seconds, so fix the
bridge rather than waiting.

## Token mismatch

The bridge token is `[bridge] token` in `killjoy.toml`. The installer creates a random one the first time.
The same value must be used:

- in `InpToken` of the MT5 EA (HTTP posts with a wrong token get `401 bad_token`),
- in the body of any `POST` you send yourself, or in the `X-Killjoy-Token` header of an export.

Where to look:

- The **Connect** screen shows the token and has a **Copy** button.
- A seal that fails with `bad_token` in the app means the app's copy of the config no longer matches the
  running service. Restart the service after editing `killjoy.toml`, because the agent reads the config
  at start.
- The file transport in `Common\Files` does not check the token, so a wrong `InpToken` still works over
  files and fails over HTTP.
- A config copied from the example file contains the placeholder token `change-me`. It works because the
  EA default is the same, but it is guessable by other local software. Replace it with a random value in
  both places.

## Locked and cannot uninstall

The service refuses to stop, and the uninstaller refuses to run, while a rule lock is active. The
uninstaller shows "KILLJOY is locked right now. You can uninstall after the day reset." This is by design
and is disclosed in the installer.

What to do:

- Wait for the lock to end. The **Today** tab shows the countdown. A day lock ends at the next day reset
  (`account.day_reset`, `00:00` by default). A weekly-loss lock ends at the start of the next trading week.
  A cooldown ends after `escalation.cooldown_min` minutes. Then uninstall normally.
- An install that was never set up (no sealed rulebook) can always be stopped and removed. Nobody should
  be trapped by an unfinished setup.
- An unlocked agent stops and uninstalls like any other program. Your data in `C:\ProgramData\Killjoy`
  and the config are kept on uninstall.
- If the PC shuts down, the lock is saved and applied again at boot. The lock does not end on restart.

## The app says LOCKED and I do not know why

The reason is shown under the big LOCKED word on **Today**, and in the `reasons` list of
`GET /v1/state`. See [architecture.md](architecture.md#lock-reasons).

| Reason | What it means |
|---|---|
| `no_rulebook` | No sealed rules yet. Seal rules on the **Rules** tab |
| `day_lock:max_loss ...` | The daily loss limit was reached. Lasts until the day reset |
| `day_lock:max_trades ...` | The trade count reached its limit |
| `day_lock:loss_streak ...` | Too many losing trades in a row |
| `day_lock:weekly_loss ...` | The weekly loss was reached. Lasts until the next week starts |
| `day_lock:profit_target ...` | The daily profit target was reached |
| `day_lock:rule_strikes N (...)` | A trade rule was broken enough times for the ladder to reach a day lock |
| `cooldown:<rule>` | A timed lock after a repeated trade-rule violation |
| `schedule:window` | The time is outside every allowed session window |
| `schedule:flat_time` | The time is past your flat time. Ends at the day reset |

Limits are compared with `>=`, so the lock starts when you reach the number, not when you go past it.
If the numbers look wrong, remember that loss limits include open (floating) P&L unless
`include_floating` is `false`.

## Sites or apps are not blocked, or are still blocked

**Not blocked while locked:**

- The site must be listed in `blocklist.domains`. There are no wildcards: every subdomain has to be listed.
  A bare domain also blocks its `www.` host.
- Browser tabs that were open before the lock can keep a live connection.
- Some antivirus products guard the hosts file. The agent checks it every 10 seconds and puts the block
  back, and logs a `tamper_hosts` event.
- An app must be in `blocklist.processes` to be closed. Names are executable names, compared without
  regard to case. Apps are closed starting `kill_grace_s` seconds after the lock begins (default 5).

**Still blocked after the lock ended:** the block is removed on unlock. If the agent was stopped while
locked, the entries between the `KILLJOY BLOCK BEGIN` and `KILLJOY BLOCK END` marker lines in
`C:\Windows\System32\drivers\etc\hosts` stay until the agent runs and unlocks. Start the service and wait
for it to unlock.

## Positions were or were not closed

What happens to open positions depends on `bridge.on_lock` and on the reason. The defaults are
`flatten_window` and `window_end = "leave"`: new entries are blocked at once, MT5 stays open for 5 minutes
while positions are open so you can exit them, and then the terminal is closed with the positions left as
they are (they ride on their server-side stops and targets). Only a day lock can flatten. A cooldown, the
session schedule and the setup gates never do. See [architecture.md](architecture.md#what-a-lock-does).

## Cannot seal rules

| Message | Cause | Fix |
|---|---|---|
| `Free allows 3 rules` (402 `free_limit`) | More than 3 rules are on in the Free edition | Turn one off |
| `Not sealed: bad_token` | The app's token does not match the service | See [Token mismatch](#token-mismatch) |
| `invalid_rulebook` with a `detail` | A field failed validation, for example a bad time or too many checklist items | Fix the field named in `detail`. Limits are in [rules.md](rules.md#validation-limits) |
| "Couldn't reach the agent." | The agent is not running | See [The app shows OFFLINE](#the-app-shows-offline) |
| A change did not apply | It loosened a rule and was queued for the cooling-off | See the yellow banner on the **Rules** tab. The change starts at the first day reset at least 24 hours away. You can cancel it |

## SmartScreen and Smart App Control

Builds that are not code-signed are blocked or warned about by Windows. Released installers are meant to
be signed. A build you compile yourself is not.

- **SmartScreen** ("Windows protected your PC") shows a warning for unrecognised or unsigned downloads.
  You can proceed with **More info, Run anyway** after you have checked where the file came from.
- **Smart App Control** (Windows 11) is stricter. When it is on, it blocks unsigned executables and
  unsigned compilers outright, with no per-file override. Options: use a signed release build, build and
  test in a different environment (the repository's app README describes building in WSL), or turn Smart
  App Control off in Windows Security under App and browser control. Turning it off cannot be undone
  without reinstalling Windows, so weigh that before doing it.
- The agent service needs administrator rights to install, because it registers a Windows service and
  edits the hosts file. The installer runs per machine and asks for elevation.
- Antivirus products can flag software that closes other programs and edits the hosts file. The agent
  behaves like that by design, so an exclusion for `C:\Program Files\Killjoy` may be needed if your
  product removes it.

## macOS

| What | Where |
|---|---|
| Service name | `com.killjoy.agent` (launchd, `/Library/LaunchDaemons/com.killjoy.agent.plist`) |
| Config and bridge token | `/Library/Application Support/Killjoy/killjoy.toml` |
| Agent log | `/Library/Logs/Killjoy/agent.log` |
| Lock state | `/Library/Application Support/Killjoy/state.json` |
| Site block | `/etc/hosts`, between the `KILLJOY BLOCK` marker lines |
| Quick health check | `curl http://127.0.0.1:47600/v1/state` |

Service commands (Terminal):

```bash
sudo launchctl print system/com.killjoy.agent | head -20      # is it loaded and running?
sudo launchctl kickstart -k system/com.killjoy.agent          # restart it (after editing killjoy.toml)
"/Library/Application Support/Killjoy/bin/killjoy-agent" check --config "/Library/Application Support/Killjoy/killjoy.toml"
tail -n 50 /Library/Logs/Killjoy/agent.log
```

**macOS won't open KILLJOY.pkg.** If macOS says it can't verify the developer, right-click (or
Control-click) the file and choose **Open**. On macOS 15 or later, open **System Settings, Privacy &
Security**, scroll to the message about KILLJOY.pkg and click **Open Anyway**.

**The installer says the installation failed.** The last step of the installer starts the lock service
and waits for it to answer. Run the installer again. If it fails again, look at
`/Library/Logs/Killjoy/agent.log` and at the end of `/var/log/install.log`, and check that nothing else
is using port 47600.

**The app shows OFFLINE.** Check that the service is loaded with the `launchctl print` command above. If
it says the service could not be found, KILLJOY was switched off under **System Settings, General,
Login Items** (the "Allow in the Background" list). Switch it back on, or run the installer again.

**A trading app is not closed while locked.** Add its name to `blocklist.processes` in `killjoy.toml`
and restart the service. Use the app's name as shown in Applications, without `.app` (for example
`"MetaTrader 5"`). Every process inside that app is matched. Windows programs running under Wine or
CrossOver are matched by their `.exe` name.

**A site still loads while locked.** Browsers with secure DNS (DNS over HTTPS) or iCloud Private Relay
can bypass `/etc/hosts`. Turn those off for the block to apply, and close tabs that were already open.

**MT5 is not reporting.** See [mt5-setup.md](mt5-setup.md#macos). The agent looks for MetaTrader's
`Common/Files` folder inside each user's `~/Library/Application Support`. For another location set
`mt5_common_dirs` in `[bridge]`.

**Uninstall.** `sudo "/Library/Application Support/Killjoy/uninstall.sh"`. It refuses while a rule lock
is running, the same as on Windows.
