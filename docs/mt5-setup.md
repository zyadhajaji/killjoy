# MetaTrader 5 setup

`KilljoyBridge` is an Expert Advisor (`software/mt5-ea/KilljoyBridge.mq5`) that connects MetaTrader 5
to the KILLJOY agent. It never opens a position on its own initiative, and it never sees your
password.

> Status: the source file header states that the EA has not yet been compiled or tested against a live
> terminal. Compile it and try it on a demo account first.

## Before you start

- The KILLJOY app is installed and the agent service is running. Installation creates a random bridge
  token and stores it in `C:\ProgramData\Killjoy\killjoy.toml` under `[bridge] token`. The app shows it
  on the **Connect** screen with a **Copy** button.
- MetaTrader 5 desktop, on Windows or on a Mac. The bridge reads the whole account, so trades placed
  from a phone or another chart are counted too.

The steps below are written for Windows. On a Mac the EA and its inputs are the same; the folders are
different. See [macOS](#macos).

## Install the bridge

1. In MetaTrader 5 choose **File, Open Data Folder**, then open `MQL5\Experts`.
2. Copy `KilljoyBridge.mq5` into that folder. The app can open its bundled copy for you: on the
   **Connect** screen use the link next to step 2, which opens Explorer on the file.
3. Open MetaEditor (press F4 in MT5), open the file and compile it (F7). It produces
   `KilljoyBridge.ex5`. Refresh the **Navigator** panel in MT5 if the EA does not appear.
4. Enable **Algo Trading** in the toolbar.
5. Drag **KilljoyBridge** onto **one chart** per terminal. In the inputs dialog, paste the bridge
   token into `InpToken`. Allow algorithmic trading in the **Common** tab if asked.
6. Within a few seconds your account appears under **Connected accounts** on the Connect screen, and
   a chip with the account number appears on **Today**.

The EA shows a status line in the corner of the chart. `KILLJOY: armed` means it is running and
unlocked. `KILLJOY: LOCKED` followed by the reasons means the agent has locked. `KILLJOY: desktop
agent not reachable` means it has lost contact with the agent.

## macOS

MetaTrader 5 for Mac runs the same terminal and the same MQL5 programs as on Windows, so
`KilljoyBridge` works unchanged. Only the folders differ, because the Mac app keeps its Windows-style
files inside your Library.

- On a Mac the bridge token is in `/Library/Application Support/Killjoy/killjoy.toml`. The app shows it
  on the **Connect** screen, as on Windows.
- The MetaTrader 5 data folder is
  `~/Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/Program Files/MetaTrader 5`.

Install the bridge:

1. On the **Connect** screen click **Show KilljoyBridge.mq5**. Finder opens on the file.
2. In Finder press **Shift-Command-G**, paste the path below and press Return:

   ```
   ~/Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/Program Files/MetaTrader 5/MQL5/Experts
   ```

3. Copy `KilljoyBridge.mq5` into that folder.
4. In MetaTrader 5 open MetaEditor (F4), open the file and compile it (F7). Then continue with steps 4
   to 6 of [Install the bridge](#install-the-bridge): enable **Algo Trading**, drag the EA onto one
   chart and paste the token into `InpToken`.

Transport on a Mac:

- **File transport (default).** The shared folder is
  `~/Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/users/<name>/AppData/Roaming/MetaQuotes/Terminal/Common/Files`.
  The agent finds it by itself: it scans every user's `~/Library/Application Support` (and CrossOver
  bottles) for a MetaTrader `Common/Files` folder. If your terminal lives somewhere else, set
  `mt5_common_dirs` in the `[bridge]` section of `killjoy.toml` and restart the service.
- **HTTP transport.** Works the same as on Windows: allow `http://127.0.0.1:47600` under **Tools,
  Options, Expert Advisors** and set `InpUseHttp` to `true`. The agent listens on `127.0.0.1:47600` on
  the Mac itself, which the terminal reaches directly.

While locked, the agent closes the whole MetaTrader 5 app. With `require_mt5_bridge = true`,
MetaTrader 5 running without a reporting bridge is closed after `bridge_grace_s` seconds, as on Windows.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `InpUseFile` | `true` | File transport through MT5's `Common\Files` folder |
| `InpUseHttp` | `false` | HTTP transport to the agent |
| `InpAgentUrl` | `http://127.0.0.1:47600` | Agent URL for HTTP transport |
| `InpToken` | `change-me` | Bridge token. Must equal `[bridge] token` in `killjoy.toml` |
| `InpReportSec` | `2` | Report interval in seconds. The EA also reports within milliseconds of every deal |
| `InpCloseOnLock` | `true` | Obey the agent's "flatten" order (`close_positions`) |
| `InpBlockNewWhileLocked` | `true` | Close anything opened while locked |
| `InpFailClosed` | `true` | Agent unreachable means block new entries |
| `InpAgentTimeoutSec` | `30` | The agent is considered gone after this many seconds of silence |
| `InpDeviationPoints` | `50` | Max slippage in points when the EA closes a position |

## Transport: files or HTTP

You can use either one, or both. File transport is the default because it needs no setup in the
terminal.

### File transport (default)

The EA and the agent exchange two JSON files in MT5's shared folder
`C:\Users\<you>\AppData\Roaming\MetaQuotes\Terminal\Common\Files`:

| File | Written by | Content |
|---|---|---|
| `killjoy_mt5_<login>.json` | The EA | The account report. Written to a temporary file and renamed so the agent never reads half a file |
| `killjoy_lock.json` | The agent, about once a second | Lock state and the sealed trade rules |
| `killjoy_px_<login>.json` | The EA | Watchlist quotes, only used by the full edition's device ticker |

The agent runs as LocalSystem, so it scans every user profile for
`AppData\Roaming\MetaQuotes\Terminal\Common\Files`. To pin it, set `mt5_common_dirs` in the `[bridge]`
section of `killjoy.toml`. The agent only reads a status file if it was modified within
`bridge_stale_s` seconds (default 20), so a leftover file from yesterday does not count. The EA only
accepts `killjoy_lock.json` if its timestamp is no more than `InpAgentTimeoutSec` seconds old.

The file transport does not check the token: the token is included in the report but the agent reads
the file directly. The files are in your own profile folder. HTTP is the authenticated path.

### HTTP transport (optional)

1. In MT5 choose **Tools, Options, Expert Advisors**, tick **Allow WebRequest for listed URL** and add
   `http://127.0.0.1:47600`.
2. In the EA inputs set `InpUseHttp` to `true`.

The EA posts the report to `POST /v1/report` (see [api.md](api.md)) with the token in the body, and the
response is the lock JSON. If the URL is not on the allow list, MT5 error 4014 occurs and the EA prints
`KILLJOY: add <url> under Tools > Options > Expert Advisors > Allow WebRequest, or use the file bridge.`
once in the Experts log.

With both enabled, the HTTP answer wins when it succeeds.

## What it reports

Each report contains:

- Account: login, server, currency
- `balance`, `equity`, `realized_pnl` (profit plus swap, commission and fees of today's deals),
  `floating_pnl`, `week_realized_pnl`, `open_positions`
- `trades_opened`, `trades_closed`, `consecutive_losses`
- `day_start_balance` (approximated as balance minus today's realised P&L)
- `algo_enabled`: whether algorithmic trading is allowed
- The last 12 rule violations and the last 25 positions closed today, each with side, entry, exit, stop
  loss, take profit, money at risk at entry and the order comment as a setup tag. The agent
  de-duplicates them, so a lost report loses nothing

"Today" follows the agent's day reset time (`account.day_reset`), converted to broker server time.

## What it enforces

The EA obeys the agent's lock state, then applies the sealed trade rules.

### While locked

- `close_positions: true` (and `InpCloseOnLock`): flatten everything and delete pending orders.
- `close_positions: false`: existing positions stay and you can close them by hand. Anything opened
  after the lock began is closed immediately, and new pending orders are deleted.

Whether `close_positions` is true depends on the agent's `on_lock` setting and the lock reason. See
[architecture.md](architecture.md#what-a-lock-does). The EA never flattens because the agent is merely
missing.

### While unlocked

The trade rules apply to every order and position: allowed symbols, max lots, stop loss required (with a
grace period), max risk per trade, minimum reward:risk, max open positions, no adding to a loser,
cooldown after a loss and news blackout. The meaning of each field is in [rules.md](rules.md#trade).

What happens to a rule-breaking order:

| Situation | Result |
|---|---|
| Pending order | Cancelled |
| Position younger than 5 seconds | Closed |
| Volume added to a position within 5 seconds | The added volume is closed. On a hedging account a partial close, on a netting account an opposite market order for the added volume |
| Older position | Closed only if `auto_close` is on for that rule. Otherwise logged and reported |

Every violation is reported to the agent with its rule id (`symbol`, `risk`, `lots`, `no_sl`, `rr`,
`max_pos`, `add_loser`, `cooldown`, `news`). The agent adds it to the escalation ladder
([rules.md](rules.md#the-ladder)). Risk and reward:risk checks allow 2% tolerance for spread and rounding.

The EA never blocks, delays or reverses a close or a reduction. It only acts on new risk.

### If the agent is unreachable

With `InpFailClosed` on, if no fresh answer arrived within `InpAgentTimeoutSec` (30 s) the EA closes
positions opened since the agent went silent and refuses new risk. It does not flatten positions that
were already open.

## Anti-bypass setting in the agent

If `require_mt5_bridge = true` in `killjoy.toml` (the installer's default config sets it), MetaTrader 5
(`terminal64.exe`) running without a reporting bridge is closed after `bridge_grace_s` seconds (default
90). Attach the EA before you start trading, and keep it attached.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Account never appears on **Connect** | EA not attached, Algo Trading off, or the EA did not compile | Check the Experts log tab in MT5. Compile in MetaEditor. Enable Algo Trading. Attach to one chart |
| Account appears then shows "not reporting" | No report for more than 30 seconds: MT5 closed, EA removed, or the terminal is disconnected | Reattach the EA. Check the **Experts** tab |
| Chart says `desktop agent not reachable` | Agent service stopped, or `killjoy_lock.json` is stale or missing | Start the `KilljoyAgent` service. See [troubleshooting.md](troubleshooting.md) |
| The agent never sees the files (portable install, other drive) | The agent only scans `AppData\Roaming\MetaQuotes\Terminal\Common\Files` under each user profile on the system drive | Set `mt5_common_dirs` in the `[bridge]` section of `killjoy.toml` to your `Common\Files` folder, or use HTTP transport |
| `KILLJOY: add http://127.0.0.1:47600 under Tools > Options...` in the log | HTTP is on but the URL is not allowed | Add the URL under **Tools, Options, Expert Advisors**, or set `InpUseHttp` to `false` |
| Report is accepted over file but rules do not change | The agent has no sealed rulebook (no `rb` in the lock file) | Seal rules in the app. The EA keeps its last rules in the meantime |
| HTTP posts return `bad_token` (401) | `InpToken` is not the agent's token | Copy the token from the Connect screen into `InpToken` |
| MT5 is closed about 90 seconds after start | `require_mt5_bridge` is on and no EA is reporting | Attach the EA, or turn the setting off in `killjoy.toml` |
| Positions closed immediately after being opened | A trade rule or a lock. The chart comment and the Experts log name the rule | Read `KILLJOY: RULE VIOLATION <rule>` in the Experts log |
| News blackout never triggers | The MQL5 economic calendar is unavailable (tester, no connection) | Check that the terminal is online and the calendar is loaded |
| Stop-loss warning on the chart | A position has no stop loss and `sl_required` is on | Add one within the grace period (default 30 s) |
