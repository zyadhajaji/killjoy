# Rules reference

The rulebook is the whole trading plan as data. It is a single JSON document, submitted to the agent
with `POST /v1/rulebook` (see [api.md](api.md)), sealed, and then frozen. It is not read from the
config file, so editing a file and restarting the service cannot change it.

The definitions come from `software/desktop-agent/src/rulebook.rs`. A complete example is in
`software/desktop-agent/config/rulebook.example.json`. You can validate a file without sending it:

```
killjoy-agent check --config C:\ProgramData\Killjoy\killjoy.toml --rulebook my-rules.json
```

This prints the rulebook hash and how many rules are on.

## The four parts

| Part | Enforced by | What it covers |
|---|---|---|
| `account` | The agent, every 500 ms | Daily and weekly limits, trading hours, flat time. A breach latches a day lock |
| `trade` | The platform bridge, on every order | Per-order rules. Each violation climbs the escalation ladder |
| `ritual` | Device (full edition) | Checklist and A+ confirm. These are carried in the rulebook and hash but need the device |
| `escalation` | The agent | What the 1st, 2nd, 3rd... trade-rule violation of the day costs |

`custom` holds user-defined rules (labels and honour rules). The top-level `version` (number) and
`name` (free text, not a rule) complete the document.

Values of `0` (or an empty list, an empty string, `false`) mean the rule is off. All fields are
optional. Missing fields take the defaults shown below.

## `account`

| Field | Type | Default | Meaning | Example |
|---|---|---|---|---|
| `max_daily_loss` | `{amount, pct}` | `0, 0` (off) | Day loss that locks. `amount` is in account currency, `pct` is a percentage (0 to 100) of the day-start balance. If both are set, either one reaching its limit counts | `{"amount": 200, "pct": 0}` |
| `max_trades_per_day` | integer | `0` (off) | The lock starts when the number of trades reaches this value (`>=`), so with `3` the third trade locks the account | `5` |
| `count_mode` | `"opened"` or `"closed"` | `"opened"` | What counts as a trade: entries taken today, or positions closed today | `"opened"` |
| `max_consecutive_losses` | integer | `0` (off) | Losing trades in a row that lock | `3` |
| `weekly_loss` | `{amount, pct}` | off | Week loss that locks until the next week start. The percentage refers to the balance at the start of the week (balance minus the week's realised P&L) | `{"amount": 0, "pct": 5}` |
| `daily_profit_target` | `{amount, pct}` | off | Day profit that locks ("hit your goal, stop") | `{"amount": 300, "pct": 0}` |
| `include_floating` | boolean | `true` | Count open (floating) P&L toward the loss limits and the profit target | `true` |
| `day_reset` | `"HH:MM"` | `"00:00"` | When the trading day rolls over, in the PC's local time. Locks from daily rules end here | `"17:00"` |
| `week_start` | `"mon"` to `"sun"` | `"mon"` | First day of the trading week. A `weekly_loss` lock ends at the first day reset on this day | `"sun"` |
| `windows` | list of session windows | `[]` (off) | Allowed trading windows. Outside every window the account is locked (`schedule:window`) | see below |
| `flat_time` | `"HH:MM"` or `""` | `""` (off) | From this time until the next day reset, no new entries (`schedule:flat_time`) | `"21:00"` |
| `flat_time_auto_close` | boolean | `false` | Opt in: also close what is still open at flat time | `false` |

Rules are evaluated per account. If any one connected account breaches a rule, everything locks.
The account's day-start balance is estimated by the MT5 bridge as `balance - realised P&L today`, so
deposits and withdrawals made today are not accounted for.

### Session windows

Each entry of `account.windows`:

| Field | Type | Meaning | Example |
|---|---|---|---|
| `name` | string | Label, up to 12 ASCII characters. Empty is allowed | `"LONDON"` |
| `tz` | IANA time zone | The zone the times are written in. Daylight saving comes from the tz database. Empty means the PC's local time | `"Europe/London"` |
| `days` | list of `mon`..`sun` | Days the window applies to. Empty means every day | `["mon","tue","wed","thu","fri"]` |
| `start` | `"HH:MM"` | Start, inclusive | `"08:00"` |
| `end` | `"HH:MM"` | End, exclusive. If `start` is later than `end` the window crosses midnight, and `days` refers to the day the window starts on | `"16:30"` |

`start` and `end` must not be equal. Several windows can be listed, and being inside any one of them
is enough.

## `trade`

Trade rules are sent to the bridge and enforced on each order and position. Every trade rule also has
an `auto_close` flag, described below.

| Field | Type | Meaning | Example |
|---|---|---|---|
| `allowed_symbols.enabled` | boolean | Turn the rule on. The list must not be empty when on | `true` |
| `allowed_symbols.symbols` | list of strings | Allowed symbols, as the broker names them. No spaces, commas or quotes, max 32 characters each. Compared in upper case | `["EURUSD","XAUUSD"]` |
| `max_risk.pct` | number | Max risk per trade as a percentage of balance, from stop-loss distance and lot size. `0` is off | `1.0` |
| `max_risk.amount` | number | Max risk per trade in account currency. If both are set, the smaller resulting limit applies | `50` |
| `max_lots.lots` | number | Max position size in lots | `2.0` |
| `sl_required.enabled` | boolean | A position needs a stop loss | `true` |
| `sl_required.grace_s` | integer 0 to 300 | Seconds allowed to add a stop loss after entry. Default `30` | `30` |
| `min_rr.ratio` | number | Minimum reward:risk. Only checked when both a stop loss and a take profit are set | `1.5` |
| `max_open_positions.count` | integer | Max positions open at once. The newest ones beyond the limit break the rule | `2` |
| `no_add_to_loser.enabled` | boolean | No adding volume to a losing position, and no new position next to a losing one on the same symbol and direction | `true` |
| `cooldown_after_loss.minutes` | integer up to 1440 | No new entries for this many minutes after today's last losing close | `15` |
| `news_blackout.before_min` | integer up to 240 | No new entries this many minutes before a high-impact calendar event for the symbol's currencies | `15` |
| `news_blackout.after_min` | integer up to 240 | Same, after the event | `15` |

The news blackout uses the MetaTrader 5 economic calendar and only high-importance events. If the
calendar is not available (for example in the strategy tester, or without a connection), the rule
cannot fire.

### `auto_close`

Each trade rule has `"auto_close": false` by default.

| `auto_close` | A pending order that breaks the rule | A position younger than 5 seconds that breaks it | An older position that breaks it |
|---|---|---|---|
| `false` | Cancelled | Closed | Logged and reported, not closed |
| `true` | Cancelled | Closed | Closed |

The 5 seconds exist because MetaTrader 5 cannot reject an order before it is sent. The bridge acts
immediately after the fill. The bridge never blocks, delays or reverses a close or a reduction. It only
acts on new risk. See [mt5-setup.md](mt5-setup.md).

## `ritual`

| Field | Type | Meaning |
|---|---|---|
| `checklist` | list of strings | Up to 5 items, each 1 to 24 plain ASCII characters. In the full edition all items must be confirmed on the device before a session starts |
| `a_plus_confirm` | boolean | A per-trade "A+ setup?" confirmation on the device |

The checklist is stored in the rulebook and counted as a rule, but the Free edition has no device to
show it on.

## `escalation`

| Field | Type | Default | Meaning |
|---|---|---|---|
| `steps` | list, 1 to 5 entries of `warn`, `cooldown`, `day_lock` | `["warn","cooldown","day_lock"]` | What the 1st, 2nd, 3rd... trade-rule violation of the day costs. The last entry repeats for later violations |
| `cooldown_min` | integer 1 to 240 | `15` | Length of a `cooldown` step |

### The ladder

The count is the number of trade-rule violations reported by the bridge so far in the trading day
(across all rules). With the default ladder:

| Violation of the day | Step | Result |
|---|---|---|
| 1st | `warn` | Logged and recorded in the stats. The bridge has already handled the order (cancelled it or closed it). No lock |
| 2nd | `cooldown` | A timed lock for `cooldown_min` minutes (`cooldown:<rule>`). No positions are flattened by a cooldown |
| 3rd and later | `day_lock` | A day lock until the next day reset (`day_lock:rule_strikes N (<rule>)`) |

Examples:

- `["day_lock"]`: the first violation of the day locks until the reset.
- `["warn","warn","cooldown"]`: two free warnings, then a cooldown on the third and on every later one.

Account-rule breaches do not use the ladder. They start a day lock immediately.

## Tighten versus loosen, and cooling-off

Sealing happens once. After that, a change is classified field by field (`compare` in `rulebook.rs`):

- **Tighter** applies immediately.
- **Looser** waits out a cooling-off. It takes effect at the first day reset that is at least 24 hours
  away. You can cancel a queued loosening (`POST /v1/rulebook/cancel`, or **Cancel it** in the app).
- A **mixed** edit is split. The tighter parts apply now, the whole new rulebook is queued as pending,
  and the response is `result: "pending"`. When the cooling-off ends, the pending rulebook replaces
  the sealed one.

Outcomes of `POST /v1/rulebook`:

| `result` | Meaning |
|---|---|
| `needs_seal` | First rulebook. In the Free edition it is sealed at once. In the full edition it waits for confirmation on the paired device |
| `applied` | Only tightening, or only the name changed. In force now. `tightened` lists the fields |
| `pending` | Contains loosening. `effective_unix` is when it applies. The `tightened` parts are already in force |
| `unchanged` | Nothing changed |

### How each field is judged

| Field(s) | Tighter | Looser |
|---|---|---|
| Caps: `max_daily_loss`, `max_trades_per_day`, `max_consecutive_losses`, `weekly_loss`, `daily_profit_target` (amount and pct), `max_risk`, `max_lots`, `max_open_positions` | A lower non-zero value, or turning one on (from 0) | A higher value, or turning one off (to 0) |
| `min_rr.ratio`, `cooldown_after_loss.minutes`, `news_blackout.before_min` and `after_min`, `escalation.cooldown_min` | A higher value, or turning one on | A lower value, or off |
| `sl_required.grace_s` | A lower number (0 is strictest) | A higher number |
| Flags: `include_floating`, `flat_time_auto_close`, `allowed_symbols.enabled`, `sl_required.enabled`, `no_add_to_loser.enabled`, `a_plus_confirm`, every `auto_close` | Turned on | Turned off |
| `allowed_symbols.symbols` | Fewer symbols (a strict subset), or the rule newly on | Any symbol added |
| `windows` | From none to some, or every new window sits entirely inside an old one (same time zone, same or fewer days, within the same hours) | Adding a window, widening one, moving it to another time zone, or removing all windows. A window that crosses midnight is only "inside" an identical one |
| `flat_time` | Set where it was off, or earlier | Turned off, or later |
| `ritual.checklist` | Items added and none removed | Any item removed or reworded |
| `escalation.steps` | A harsher step at some position and none softer | A softer step at any position, even if another got harsher |
| Honour rules in `custom` | Added | Removed or reworded |

These always count as looser and are never applied instantly, because they change what "a day" or "a
trade" means: `account.day_reset`, `account.week_start`, `account.count_mode`.

Window names, the rulebook `name` and the labels of `enforced` custom rules are free to change.

## `custom`

User-defined rules. Each entry:

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Your name for the rule, for example "No Fridays" |
| `kind` | `"enforced"` or `"honour"` | Say which kind it is |
| `uses` | list of paths | For `enforced`: the catalogue blocks it is made of, as paths into the rulebook, for example `["account.windows"]` or `["trade.max_risk"]`. Every path must start with `account.` or `trade.` and exist. The values live in those blocks |
| `text` | string | For `honour`: the text, 1 to 24 plain ASCII characters |
| `when` | `"session"` or `"trade"` | For `honour`: confirm once per session, or per trade |

An `enforced` rule is only a label over blocks that KILLJOY already checks. An `honour` rule is free
text KILLJOY cannot check ("only trade with the 4h trend"). It is tracked as confirmed or skipped and is
never presented as enforced. Session honour rules share the 5 checklist slots. At most 3 per-trade honour
rules are allowed.

## Validation limits

A rulebook is rejected with `400 invalid_rulebook` and a `detail` string if any of these fail:

- Amounts are finite and not negative. Percentages are 0 to 100.
- `day_reset`, `flat_time` and window times are `HH:MM`. `week_start` and window `days` are `mon`..`sun`.
  Window time zones must exist in the tz database. Window names are at most 12 ASCII characters.
- `allowed_symbols` is not empty when enabled and has no bad characters.
- `sl_required.grace_s` is at most 300, `cooldown_after_loss.minutes` at most 1440 and the news minutes at
  most 240.
- Checklist: at most 5 items of 1 to 24 ASCII characters. Checklist plus session honour rules is at most 5.
- `escalation.steps` has 1 to 5 entries, each `warn`, `cooldown` or `day_lock`. `cooldown_min` is 1 to 240.

In the Free edition the number of switched-on rules must also be at most 3 (`402 free_limit`).

## Templates

The files in `software/desktop-agent/config/templates/` are complete rulebooks you can start from.
Account-loss values are percentages of the balance. All use the default escalation ladder
(`warn`, `cooldown`, `day_lock`, 15-minute cooldown), `day_reset` `00:00` and `week_start` `mon`.

| File | Summary |
|---|---|
| `standard.json` | 2% daily loss, 5 trades, 3 losses in a row, 5% weekly loss. 1% risk per trade, stop loss required, minimum 1.5 R:R, 2 open positions, no adding to losers, 15 minute cooldown, 15 minute news blackout. Checklist of three items |
| `conservative.json` | 1% daily loss, 3 trades, 2 losses in a row, 3% weekly loss. 0.5% risk, minimum 2 R:R, 1 open position, 30 minute cooldown, 30 minute news blackout |
| `aggressive.json` | 4% daily loss, 10 trades, 4 losses in a row, 8% weekly loss. 2% risk, minimum 1 R:R, 4 open positions, 5 minute cooldown and news blackout |
| `london-only.json` | Standard limits plus a Monday to Friday London window (08:00 to 16:30, `Europe/London`) |
| `ny-open-scalper.json` | 1.5% daily loss, 1.5% profit target, 6 trades, 2 losses in a row, NY open window 09:30 to 11:30 (`America/New_York`). 0.5% risk, 1 open position, 10 minute cooldown. Includes an "A+ setup only" per-trade honour rule |
| `prop-eval-ftmo-style.json` | 4% daily loss, 7% weekly loss, 6 trades, 3 losses in a row. 1% risk, stop loss required, minimum 1.5 R:R, 3 open positions, 2 minute news blackout |
| `prop-eval-topstep-style.json` | 1000 currency units daily loss, 1500 profit target, 8 trades, 3 losses in a row, max 5 lots, 1 open position. A CME window from 17:00 to 15:10 `America/Chicago`, Sunday to Thursday start days, with a checklist item "flat by 15:10 CT" |
| `swing-2-trades-a-week.json` | 2% daily loss, 1 trade a day, 2 losses in a row, 4% weekly loss. 2 R:R minimum, 240 minute cooldown after a loss, 30 minute news blackout. The "max 2 trades this week" rule is an honour rule, not an enforced limit |
| `_sessions.json` | Not a rulebook. A list of ready-made session windows to copy into `account.windows`: SYDNEY, TOKYO, LONDON, NY and NY CASH, with their time zones |

The templates are starting points for plans. They are not affiliated with or endorsed by any firm
whose name appears in a file name, and the numbers are examples. Check your own firm's current rules.
