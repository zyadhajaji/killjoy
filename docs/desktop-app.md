# Using the desktop app

The KILLJOY app is a small window (Tauri 2, dark theme) with four tabs: **Today**, **Rules**,
**History** and **Connect**. It is only a viewer and a form. The lock itself is done by the agent
service, so closing or killing the app changes nothing.

The screenshots show the Free edition (the `FREE` tag next to the logo).

## Status pill

The pill at the top right shows the agent state and updates every second.

| Pill | Meaning |
|---|---|
| `SET UP` (amber) | No sealed rulebook yet. The lock is on until you seal rules |
| `OPEN` (green) | Rules are sealed and nothing is locking |
| `LOCKED` (red) | At least one lock reason is active |
| `CONNECTING` | The first answer from the agent has not arrived yet |
| `OFFLINE` | The app cannot reach the agent. A retry button is shown. See [troubleshooting.md](troubleshooting.md) |

## Welcome and first start

![Welcome screen on a fresh install](images/app-welcome.png)

On a fresh install the **Today** tab shows "Follow your plan" and a **Write your rules** button. The
tiles below it still show the day's numbers if a platform is connected, with "No max loss set",
"No trade limit set" and "No streak limit set" in place of the limits.

## Rules

![The Free rules wizard with three rules switched on](images/app-rules.png)

Step 1 of 2 is picking rules. The counter at the top right shows how many rules are switched on out of
the edition's limit (3 in Free). Once you reach the limit, the other cards are dimmed with the text "3 of 3
used. Turn one off first." Step 2 is the confirmation dialog.

The Free wizard offers six rules. Each one writes to the rulebook (see [rules.md](rules.md)).

| Card | Rulebook field | Options |
|---|---|---|
| Max daily loss | `account.max_daily_loss.amount` | 50, 100, 200, 500, or your own amount |
| Max trades a day | `account.max_trades_per_day` | 1, 2, 3, 5, or your own number |
| Losses in a row | `account.max_consecutive_losses` | 2, 3 |
| Trading hours | `account.windows` | From and to times, Monday to Friday, in your PC's time zone |
| Daily profit target | `account.daily_profit_target.amount` | 100, 200, 300, 500, or your own amount |
| Stop loss on every trade | `trade.sl_required` | On. 30 seconds to add a stop. Needs MT5 connected |

Choose the rules and press the seal button at the bottom. A dialog titled "Seal these rules?" lists them
and repeats the terms: once sealed, breaking one locks your trading apps until the next reset. You can
make rules stricter any time. Making them looser waits 24 hours.

### After sealing

![Sealed rules with a queued loosening](images/app-rules-sealed.png)

The Rules tab now shows the sealed list, the rulebook hash and the time the day resets (for example
"Rulebook 450746E9 · Day resets at 00:00"). **Change my rules** opens the same wizard on your current
values.

- A change that makes things stricter applies at once.
- A change that makes something looser is queued. The yellow banner shows what and when it starts, for
  example "Loosening queued. Looser max loss starts Fri 12:00 AM. Until then the stricter ones hold." The
  **Cancel it** button drops the queued change.

The screenshot shows the Rules tab while the account is locked (the pill is red). Rules can still be
edited and tightened while locked.

The other rule types (risk per trade, max lots, minimum reward:risk, symbol list, news blackout, cooldown
after a loss and so on) are part of the full edition's rulebook and can be applied through the API.
They are not in the Free wizard.

## Today

![Today while trading is open](images/app-today-open.png)

When rules are sealed and nothing is locking, Today says **OPEN** and shows four tiles.

| Tile | Shows |
|---|---|
| Day P&L | Realised plus open P&L of all connected accounts, with a bar showing how much of the max daily loss is used. Colour changes at 70% and at 100% |
| Trades | Trades opened today against the limit, as dots, and how many are left |
| Losses in a row | The current losing streak against the limit |
| Discipline | Score out of 100, and the number of clean days in a row |

Below the tiles, a chip lists each connected platform account (for example "MT5 5123 · ICMarketsSC-Demo").
If a platform is not reporting it says "NOT REPORTING", and if nothing is connected a **Connect MT5**
button is shown.

The discipline score is the average of the share of your trades that broke no rule and the share of
days without a trade-rule violation.

### Locked

![Today while locked, with the countdown](images/app-today-locked.png)

When a lock is active, the whole window turns red and shows **LOCKED**, the reason (for example "Max
daily loss hit"), and a countdown "Unlocks in" to the end of the lock (the day reset, or the end of a
cooldown). The tiles that reached their limit are highlighted. The **Open the lock screen** button shows
the lock screen window again.

Lock reasons shown by the app: max daily loss, weekly loss, out of trades, too many losses in a row,
target hit, kill switch, third strike, cooldown, outside your hours, past your flat time and no rules yet.

## History

![History screen with the cost of breaking rules](images/app-history.png)

History covers your own trades, split into two groups: the ones that followed the plan and the ones that
broke a rule.

- **Followed the plan** and **Broke a rule** show total P&L, number of trades and win rate for each group.
- The table lists each rule you broke: how many times it was broken, how many trades were involved and the
  P&L of those trades.

The Free edition shows the last 7 days of data. The data files themselves are not trimmed. The full
edition covers the whole history. The `GET /v1/export` endpoint ([api.md](api.md#get-v1export)) returns
your data as CSV, XLSX or JSON.

## Connect

![Connect screen with the bridge steps and the token](images/app-connect.png)

The Connect tab walks through attaching the MT5 bridge. The token on the page is the bridge token from
`killjoy.toml`. **Copy** puts it on the clipboard.

1. Open MT5, then File, Open Data Folder, MQL5, Experts.
2. Copy the bridge into that folder. The link next to this step opens Explorer on the bundled
   `KilljoyBridge.mq5`.
3. Attach it to any chart, allow Algo Trading and paste the token when the inputs dialog asks.
4. Your account appears under **Connected accounts** within a few seconds, with its balance, today's
   P&L, and number of open positions. Accounts that stopped reporting for more than 30 seconds show "not
   reporting".

The bundled file is source code (`.mq5`). It has to be compiled in MetaEditor before MT5 can run it. The
full steps are in [mt5-setup.md](mt5-setup.md).

## The lock screen

![The lock screen window](images/lock-screen.png)

When the state changes from open to locked, the app opens the lock screen automatically. It is a separate
always-on-top window (about 980 by 700 pixels), not a full-screen takeover. By then the agent has already
closed the trading apps. The window shows:

- A one-line message for the reason, with a rotating set of lines per rule.
- **Rule broken**, **Day P&L**, **Trades** (used of the limit) and **Discipline** rows.
- The countdown to the end of the lock. During a cooldown the row is labelled **Cooldown**.
- A closing line. In the Free edition it reads "Close the charts. Wait it out. Write it down."

There is no unlock button on the lock screen. A lock ends when its reason ends: at the day reset, when
the cooldown runs out, or when a session window opens. You can close the lock screen window and reopen
it from the **Today** tab.

## Tray icon

The app puts an icon in the notification area with the tooltip "KILLJOY Free".

- Left-click the icon, or choose **Open KILLJOY**, to show the window.
- Closing the main window hides it to the tray instead of quitting, so the lock screen can still appear.
- **Quit (the lock keeps running)** exits the app. The agent service keeps enforcing.

## Developing the UI without the agent

From `software/app`, `node dev-server.mjs --mock` serves the UI at `http://127.0.0.1:5190` with a fake
agent. Variants: `--mock=locked`, `--mock=sealed`, `--mock=draft` and `--mock=empty`. Add `#rules`,
`#history` or `#connect` to the address to open a tab.
