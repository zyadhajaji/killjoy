# Architecture

This page describes how KILLJOY is put together and what it does when a rule is broken. It is
based on the source in `software/desktop-agent/src` (`agent.rs`, `state.rs`, `rules.rs`,
`rulebook.rs`, `vault.rs`, `edition.rs`, `bridge.rs`, `service.rs`).

## Components

| Component | Runs as | Job |
|---|---|---|
| `killjoy-agent` (Rust) | Windows service `KilljoyAgent`, LocalSystem | Holds the sealed rulebook, evaluates account rules, owns the lock state, closes blocklisted processes, edits the hosts file, tracks trades, serves the local HTTP API |
| KILLJOY app (Tauri 2) | Normal user | Shows status, rule setup, history and the connection screen. Draws the lock screen window. Has a tray icon |
| `KilljoyBridge.mq5` (MQL5 EA) | Inside MetaTrader 5 | Reports balance, P&L, closed trades and rule violations to the agent. Enforces trade rules on orders and positions |
| `killjoy-mcp` (Node.js) | Started by an MCP client | Rule check, journal and kill switch for AI trading agents. Reads the desktop lock state, read-only |

```mermaid
flowchart LR
    MT5["MetaTrader 5<br/>KilljoyBridge EA"]
    subgraph SVC["killjoy-agent (Windows service, LocalSystem)"]
        LOOP["Enforcement loop<br/>every 500 ms"]
        RB["Sealed rulebook"]
        TR["Tracker and stats"]
        API["HTTP API<br/>127.0.0.1:47600"]
        FILES["File bridge<br/>MT5 Common\\Files"]
    end
    APP["KILLJOY app<br/>(Tauri, normal user)"]
    MCP["killjoy-mcp<br/>(MCP server)"]
    AGENT["AI agent<br/>(MCP client)"]
    OS["Trading apps (closed)<br/>hosts file (sites blocked)"]

    MT5 -- "report (file or HTTP)" --> FILES
    MT5 -- "report (HTTP, optional)" --> API
    FILES -- "lock state and trade rules" --> MT5
    API -- "lock state and trade rules" --> MT5
    LOOP --> RB
    LOOP --> TR
    LOOP --> OS
    APP -- "GET/POST /v1/*" --> API
    MCP -- "GET /v1/state" --> API
    AGENT --> MCP
```

## Process and privilege split

- The agent runs as a service under LocalSystem. It needs that to edit
  `C:\Windows\System32\drivers\etc\hosts` and to terminate processes.
- The app runs as the logged-in user. It only displays state and sends requests. Closing the app, or
  choosing **Quit** in the tray menu, does not change enforcement.
- The app's page code never holds the bridge token. The Tauri shell (`src-tauri/src/main.rs`) reads
  the token from `killjoy.toml` and adds it to every POST body before forwarding it to the agent. It
  only forwards paths that start with `/v1/`.
- `C:\ProgramData\Killjoy` is set up by the installer so that SYSTEM and Administrators can write and
  standard users can read. Standard users can see the config (the app needs the token) but cannot
  change rules or state through the file system.
- The HTTP API binds to loopback (`127.0.0.1:47600` by default). A token stops other local software
  and web pages from posting fake data. It does not stop the machine's own administrator, and
  nothing running locally can.
- The service restarts itself when killed (service recovery actions), and it refuses a Stop request
  while a lock is active. A system shutdown is always honoured. The lock is persisted and applied
  again at boot.

## The enforcement loop

`agent::run` ticks every 500 ms. Each tick does this:

1. **Rulebook in force.** If a queued loosening has reached its effective time, it is applied now
   (see [rules.md](rules.md#tighten-versus-loosen-and-cooling-off)).
2. **Day boundaries.** From the rulebook's `day_reset` and `week_start`, compute the current trading
   day, the next reset and the next week start. A change of trading day closes the previous day in
   the tracker (clean-day flag, streak).
3. **Account numbers.** Take the latest report of each connected account. Reports older than the
   current day start are dropped.
4. **Collect lock reasons** (below). The PC is LOCKED when there is at least one reason.
5. **Expire** a day lock whose `until` has passed.
6. **Evaluate account rules** (`rules::evaluate`). The first breach latches a day lock. A
   `weekly_loss` breach latches until the next week start, everything else until the next day reset.
7. **Run new trade-rule violations** reported by the bridge through the escalation ladder.
8. **Apply the transition.** On LOCKED the hosts block is written. On UNLOCKED it is removed. The
   state is written to `state.json` whenever it changes.
9. **Enforce while locked.** After `kill_grace_s` (default 5 s) of being locked, blocklisted
   processes are terminated on every tick. Every 10 s the hosts block is verified and re-applied if
   it is missing, which also logs a `tamper_hosts` event.

Rules come from the sealed rulebook, never from `killjoy.toml`. Account rules are evaluated in the
agent. Trade rules are shipped to the bridge inside the lock JSON and enforced there.

## Lock state machine

There are two states, `OPEN` and `LOCKED`. There is no code path that unlocks on its own initiative:
every lock reason has to go away by itself (a latched lock reaches its end time, a session window
opens, a cooldown runs out). New reasons only add to the set.

```mermaid
stateDiagram-v2
    [*] --> LOCKED: no sealed rulebook
    LOCKED --> OPEN: rulebook sealed and no other reason
    OPEN --> LOCKED: account rule breached (day lock)
    OPEN --> LOCKED: 3rd trade-rule violation (day lock, default ladder)
    OPEN --> LOCKED: 2nd trade-rule violation (timed cooldown, default ladder)
    OPEN --> LOCKED: outside every session window
    OPEN --> LOCKED: past flat time
    LOCKED --> OPEN: day reset reached
    LOCKED --> OPEN: cooldown over
    LOCKED --> OPEN: session window opens
```

### Lock reasons

Every reason is a string. The app turns them into text. They are returned in `reasons` by
`GET /v1/state`.

| Reason | Meaning | Latched? | Ends |
|---|---|---|---|
| `no_rulebook` | No sealed rulebook (fresh install, or the store is corrupt) | No | A rulebook is sealed |
| `day_lock:<detail>` | An account rule was breached, the kill switch was pressed, or the escalation ladder reached `day_lock`. `<detail>` starts with the rule id: `max_loss`, `max_trades`, `loss_streak`, `weekly_loss`, `profit_target`, `rule_strikes`, `kill_switch` | Yes, persisted | Next day reset (next week start for `weekly_loss`) |
| `cooldown:<rule>` | A trade-rule violation hit a `cooldown` step of the ladder. `<rule>` is the rule that was broken | Yes, persisted | After `escalation.cooldown_min` minutes |
| `schedule:window` | `account.windows` is not empty and the current time is outside all of them | No | A window opens |
| `schedule:flat_time` | The clock is past `account.flat_time` and before the next day reset | No | Day reset |
| `unpaired`, `device:*`, `device_link_lost` | Full edition only: no paired device, the device reports a lock, or the device link is dead | See below | See below |

In the Free edition the device reasons never occur: there is no device link and `unpaired` is not
raised.

A latched lock is a `Hold { reason, until_unix }` saved in `state.json`. Only one hold exists at a
time. A new breach during an active hold does not replace it.

### What a lock does

- **Hosts block.** Domains in `blocklist.domains` are written between marker lines in the hosts file
  (`0.0.0.0` and `::` entries). A bare domain such as `tradingview.com` also blocks `www.`. There
  are no wildcards: every subdomain must be listed. Tabs that are already open can keep a live
  connection.
- **Process kill.** Executables in `blocklist.processes` are terminated (default list:
  `terminal64.exe`, `terminal.exe`, `ctrader.exe`, `ninjatrader.exe`; the example config adds more).
- **Positions.** What happens to open MT5 positions depends on `bridge.on_lock` and on the reason.
  See [mt5-setup.md](mt5-setup.md#what-it-enforces).
- **Tell the bridges.** The lock JSON (`locked`, `close_positions`, `reasons`, ...) is returned to
  every report and written to `killjoy_lock.json` once a second.

`on_lock` values:

| Value | Behaviour |
|---|---|
| `flatten` | Close everything at once, then close the terminals |
| `flatten_window` (default) | Block new entries at once. MT5 stays open for `flatten_window_s` (default 300) while it still has positions, so you can exit. Then `window_end` applies (`leave` by default, or `flatten`) |
| `leave` | Never touch positions. Terminals close after `kill_grace_s` |

Only a day lock (breach, third strike, kill switch) can flatten positions. A cooldown, the session
schedule and setup gates never do. Flat time closes positions only if `flat_time_auto_close` is on.

## Persistence

`state.json` (in the data folder, `C:\ProgramData\Killjoy` by default) holds the lock: `locked`,
`reasons`, the hold, the cooldown end, the last trading day seen and the lock start time. It is
written atomically (temp file and rename). The agent loads it on start, so a restart or reboot cannot
unlock: the lock stays until its own end time.

A missing `state.json` is a fresh install. A corrupt one is logged and treated as clean. In that
case the rulebook and the reasons are recomputed on the first tick.

## Fail-closed points

- No sealed rulebook: LOCKED with `no_rulebook`. A corrupt `rulebook.json` is also "no rulebook".
- A persisted lock, day lock and cooldown survive restarts and reboots.
- The hosts block is checked every 10 s while locked and put back if someone removed it.
- A session window or flat time that fails to parse counts as closed.
- The bridge treats an unreachable agent as "block new entries" (`InpFailClosed`).
- `require_mt5_bridge`: if on, MT5 running with no reporting bridge EA is closed after
  `bridge_grace_s` (90 s). The example config shipped by the installer sets this to `true`. The code
  default is `false`.
- The service refuses Stop while locked, with one exception: an install that has no sealed rulebook
  can always be stopped and removed, so nobody is trapped by an unfinished setup.
- Full edition only: no pairing key means LOCKED, and no verified device heartbeat means LOCKED.

## Data files and encryption

All of these live in the data folder next to `state.json`.

| File | Content | Encrypted |
|---|---|---|
| `killjoy.toml` | Machine settings: blocklist, bridge, token, paths | No |
| `state.json` | Lock state | No |
| `rulebook.json` | Sealed rulebook, draft, pending loosening | No |
| `trades.jsonl` | One closed trade per line, with the rule ids it broke | Yes |
| `violations.jsonl` | Trade-rule violations and account breaches | Yes |
| `journal.jsonl` | Journal text | Yes |
| `events.jsonl` | Lock, breach, tamper and export events | Yes |
| `honour.jsonl` | Confirmed or skipped honour rules | Yes |
| `data.key` | The data key, wrapped by Windows DPAPI | n/a |
| `agent.log` | Log file | No |

Each line of an encrypted file is sealed with AES-256-GCM using a fresh random nonce and stored as
`kj1:<hex>`. The 32-byte key is generated on first start and stored in `data.key`, wrapped with DPAPI
under the account the agent runs as (LocalSystem for the service). Copying the data folder to
another machine, or reading the disk offline, does not reveal the history. An administrator on the
same machine can still run code as SYSTEM, so this is protection at rest, not against a local
administrator.

If the key cannot be created or loaded, the agent keeps running and writes plain text, and logs an
error. Lines without the `kj1:` prefix are read as plain text, so older files keep working. If an
existing key cannot be unwrapped it is never replaced, because that would orphan the data.

`GET /v1/device` reports `encrypted_at_rest`. Exports (`/v1/export`) are decrypted data and leave the
vault only through the authenticated loopback call.

Nothing is uploaded. Email reports exist in the config but are off by default, and their transports
are stubs in the current code.

## Editions

The edition is chosen at compile time with the Cargo feature `free` and cannot be changed by a
setting (`src/edition.rs`).

| | Free | Full |
|---|---|---|
| Rules switched on at once | 3 | All |
| Stats look-back | 7 days | All |
| Device | None. The rulebook is sealed on screen | Needs a paired device that signs sealing and unlocking |
| Service Stop while locked | Refused | Refused |
| `GET /v1/edition` | `{"edition":"free","max_rules":3,"history_days":7,"device":false}` | `{"edition":"full","max_rules":null,"history_days":null,"device":true}` |

Free details:

- `POST /v1/rulebook` answers `402 free_limit` if more than 3 rules are on. The count is the number of
  switched-on rules in `Rulebook::active_rules` (it also counts the checklist, the A+ confirm and
  honour rules, not only account limits).
- The first rulebook is sealed immediately, with no device step.
- The stats window is applied when stats are served (`history_from`). The data files are not trimmed.
- Account rules, tightening and the cooling-off work the same way as in the full edition.
