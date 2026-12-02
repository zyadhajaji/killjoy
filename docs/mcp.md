# KILLJOY for AI trading agents (MCP)

`killjoy-mcp` is an [MCP](https://modelcontextprotocol.io) server that sits between an AI agent and the
order button. A human seals the rules. The agent must ask before every order, and gets one of three
answers: `allowed`, `blocked` or `needs_human`. It also keeps a journal and a kill switch.

The code is in `mcp/` (`src/index.js` for the server and CLI, `src/engine.js` for the rule engine,
`src/store.js` for storage, `src/desktop.js` for the optional desktop link).

## What this is and is not

The server is a rule check that your agent agrees to call. It does not place orders and cannot stop
an agent that does not call it. Read [Honest limits](#honest-limits) before relying on it.

## Install

Requires Node.js 18 or later.

```bash
git clone https://github.com/zyadhajaji/killjoy
cd killjoy/mcp
npm install
npm test        # optional
```

## Seal the rules (a human does this)

Rules are sealed from the command line, not by the agent. The first rulebook is sealed immediately, and
only a human can seal it.

```bash
node src/index.js rules example > rules.json    # print an example, then edit it
node src/index.js rules set rules.json          # seal (first time) or change
node src/index.js rules                         # show what is sealed and what is pending
node src/index.js rules cancel                  # drop a queued loosening
```

`rules set` merges the file into the rules in force, so a partial file only changes the fields it
contains. The CLI prints the result as JSON and exits with a non-zero code if the rules were invalid.

Making a rule stricter applies at once. Making one looser is queued for a 24 hour cooling-off
(24 hours from the request, not the next day reset) and takes effect automatically after that. Agents
can only tighten.

The example rulebook:

```json
{
  "max_daily_loss": 200,
  "max_trades_per_day": 3,
  "max_consecutive_losses": 2,
  "daily_profit_target": 300,
  "trading_hours": { "start": "08:00", "end": "16:30", "days": ["mon", "tue", "wed", "thu", "fri"] },
  "max_risk_per_trade": 50,
  "require_stop_loss": true,
  "min_reward_risk": 1.5,
  "max_open_positions": 2,
  "allowed_symbols": ["EURUSD", "GBPUSD", "XAUUSD"],
  "cooldown_after_loss_min": 15,
  "require_thesis_chars": 40,
  "max_orders_per_minute": 3,
  "human_approval_above_risk": 100,
  "no_averaging_down": true
}
```

### Rule reference

Everything is off at `0`, `false`, `[]` or `null`. Amounts are in account currency. Rule ids are the field
names.

| Rule | Type | Meaning | Tighter means |
|---|---|---|---|
| `max_daily_loss` | number | Blocks when the day's realised loss reaches it, and when this order plus open risk would exceed it | Lower |
| `max_trades_per_day` | integer | Orders recorded as opened today | Lower |
| `max_consecutive_losses` | integer | Losing closes in a row today | Lower |
| `daily_profit_target` | number | Blocks once today's realised profit reaches it | Lower |
| `trading_hours` | `{start, end, days}` | Allowed window in the machine's local time. `start` later than `end` crosses midnight. `days` empty means every day | A window inside the old one |
| `day_reset` | `"HH:MM"` | When the trading day rolls over (local time). Default `00:00` | Any change counts as looser |
| `max_risk_per_trade` | number | The order's stated `risk` must not exceed it. Orders without a `risk` are blocked when this is on | Lower |
| `require_stop_loss` | boolean | The order needs a stop on the correct side of the entry | Turning on |
| `min_reward_risk` | number | Needs `entry`, `stop_loss` and `take_profit` | Higher |
| `max_position_lots` | number | Maximum `lots` on one order | Lower |
| `max_open_positions` | integer | Positions recorded as open and not yet closed | Lower |
| `allowed_symbols` | list | Empty means any symbol | A strict subset of the old list |
| `cooldown_after_loss_min` | integer | Minutes after the last recorded losing close | Higher |
| `require_thesis_chars` | integer | Minimum length of the written `thesis` | Higher |
| `max_orders_per_minute` | integer | Runaway-loop brake | Lower |
| `human_approval_above_risk` | number | An otherwise allowed order with `risk` above this returns `needs_human` | Lower |
| `no_averaging_down` | boolean | No adding to a losing open position in the same symbol and direction (needs `entry` on both) | Turning on |

The last four from `require_thesis_chars` down are the agent-only rules: they have no equivalent in
the desktop rulebook. An unknown rule id, or a value of the wrong type, is rejected with
`invalid_rules`.

## Client configuration

Use an absolute path to `src/index.js`. The server speaks MCP over stdio and the client starts it.

### Claude Desktop

Edit `claude_desktop_config.json` (on Windows: `%APPDATA%\Claude\claude_desktop_config.json`) and restart
the app:

```json
{
  "mcpServers": {
    "killjoy": {
      "command": "node",
      "args": ["C:\\path\\to\\killjoy\\mcp\\src\\index.js"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add killjoy -- node /path/to/killjoy/mcp/src/index.js
```

### Cursor

Add to `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (per project):

```json
{
  "mcpServers": {
    "killjoy": {
      "command": "node",
      "args": ["/path/to/killjoy/mcp/src/index.js"]
    }
  }
}
```

### Environment variables

| Variable | Meaning |
|---|---|
| `KILLJOY_HOME` | Where rules and the journal are stored. Default `~/.killjoy` |
| `KILLJOY_CONFIG` | Path to the desktop agent's `killjoy.toml`, used to find the agent address. Default `C:\ProgramData\Killjoy\killjoy.toml` on Windows |
| `KILLJOY_AGENT` | `host:port` of the desktop agent, used only when the config file cannot be read |

Pass them in the client config with an `"env"` object next to `command` and `args`.

### Server instructions

The server gives the client these instructions: call `killjoy_check_trade` before every order and only
place it if the decision is `allowed`. If it is `needs_human`, ask the user and wait. If it is `blocked`,
do not retry with tweaked numbers, tell the user which rule and stop. After placing an order call
`killjoy_record_open`, and when it closes call `killjoy_record_close`. Agents can make rules stricter,
never looser.

## Tools

Every tool returns its result as pretty-printed JSON in a text block. The examples below assume the
example rulebook above, an empty journal, and the date 2 December 2026.

### killjoy_check_trade

Call before every order. Every call is written to the journal.

| Input | Type | Required | Meaning |
|---|---|---|---|
| `symbol` | string | yes | For example `EURUSD`, `XAUUSD`, `NQ`, `BTCUSDT` |
| `side` | `"buy"` or `"sell"` | yes | |
| `lots` | number >= 0 | no | Size in lots, contracts or units |
| `entry` | number > 0 | no | |
| `stop_loss` | number > 0 | no | |
| `take_profit` | number > 0 | no | |
| `risk` | number >= 0 | no | Account currency lost if the stop is hit |
| `thesis` | string | no | Why this trade, in plain words |

Output: `decision` (`allowed`, `blocked` or `needs_human`), `reasons` (each with `rule`, `label`,
`detail`), `warnings`, `remaining` (`loss_budget` and `trades`, or `null` when that rule is off) and
`day`.

An allowed order:

```json
{
  "symbol": "EURUSD", "side": "buy", "lots": 0.5, "entry": 1.0850, "stop_loss": 1.0800,
  "take_profit": 1.0950, "risk": 25,
  "thesis": "Retest of the 4h support after the London sweep, trend is up."
}
```
```json
{
  "decision": "allowed",
  "reasons": [],
  "warnings": [],
  "remaining": { "loss_budget": 200, "trades": 3 },
  "day": "2026-12-02"
}
```

A blocked order (no stop loss, off-list symbol, too much risk, no thesis):

```json
{ "symbol": "GBPJPY", "side": "buy", "lots": 1, "entry": 190.5, "risk": 80 }
```
```json
{
  "decision": "blocked",
  "reasons": [
    { "rule": "allowed_symbols", "label": "Allowed symbols", "detail": "GBPJPY is not on the list: EURUSD, GBPUSD, XAUUSD." },
    { "rule": "require_stop_loss", "label": "Stop loss on every trade", "detail": "No stop loss on the order." },
    { "rule": "max_risk_per_trade", "label": "Max risk per trade", "detail": "Risks 80, the limit is 50." },
    { "rule": "min_reward_risk", "label": "Minimum reward:risk", "detail": "Needs entry, stop loss and take profit to check reward:risk." },
    { "rule": "require_thesis_chars", "label": "Written thesis before each order", "detail": "Write why first: at least 40 characters of thesis." }
  ],
  "warnings": [],
  "remaining": { "loss_budget": 200, "trades": 3 },
  "day": "2026-12-02"
}
```

If the order passes every rule but its `risk` is above `human_approval_above_risk`, the decision is
`needs_human` and `reasons` contains one entry with `rule: "human_approval_above_risk"`.

Other reasons you may see: `desktop_lock` (the desktop agent is locked), `kill_switch`, `max_daily_loss`,
`daily_profit_target`, `max_trades_per_day`, `max_consecutive_losses`, `trading_hours`,
`cooldown_after_loss_min`, `max_open_positions`, `max_orders_per_minute`, `max_position_lots` and
`no_averaging_down`.

Warnings appear when 70% or more of the daily loss is used, and as "Last trade of the day." when only one
trade is left under `max_trades_per_day`.

With no sealed rulebook the answer is always
`{"decision":"blocked","reasons":[{"rule":"no_rulebook","detail":"No rules sealed yet. A human runs: node mcp/src/index.js rules set rules.json"}]}`.

### killjoy_record_open

Call right after an order fills, with the broker's position or order id.

| Input | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | Broker position or order id |
| `symbol`, `side`, `lots`, `entry`, `stop_loss`, `take_profit`, `risk`, `thesis` | as above | `symbol` and `side` required | Same fields as the check |
| `broke` | list of strings | no | Rule ids the agent knowingly broke. Honesty improves the journal |

```json
{ "id": "98123401", "symbol": "EURUSD", "side": "buy", "lots": 0.5, "entry": 1.0850,
  "stop_loss": 1.0800, "take_profit": 1.0950, "risk": 25 }
```
```json
{ "recorded": true, "day": "2026-12-02" }
```

### killjoy_record_close

Call when a position closes, with its realised P&L (negative for a loss).

| Input | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | Same id as the open |
| `pnl` | number | yes | Realised P&L in account currency |
| `how` | `stop_loss`, `take_profit`, `manual`, `other` | no | |
| `moved_stop` | boolean | no | The stop was moved further away. Recorded as a broken `moved_stop` rule |
| `note` | string | no | |

```json
{ "id": "98123401", "pnl": -25, "how": "stop_loss" }
```
```json
{ "recorded": true, "day_pnl": -25, "losses_in_a_row": 1, "day_over": false, "journal_entries": 3 }
```

`day_over` is `true` when the daily loss limit or profit target has been reached.

### killjoy_status

No input. Locked or open, the day's numbers and the next reset.

```json
{
  "sealed": true,
  "locked": false,
  "why": [],
  "day": "2026-12-02",
  "pnl": -25,
  "trades": 1,
  "losses_in_a_row": 1,
  "open_positions": [],
  "next_reset": "2026-12-03T00:00:00.000Z",
  "desktop_app": "not running"
}
```

`desktop_app` is `"not running"`, `"open"` or `"locked"`. `why` lists the account-level reasons when
`locked` is `true`. The `locked` value comes from probing the rules with a dummy order, and ignores the
per-order rules (symbol, stop loss, risk, reward:risk, thesis and lots).

### killjoy_get_rules

No input. The rules that are on, and any waiting loosening.

```json
{
  "sealed": { "hash": "5d3b8a10", "sealed_at": "2026-12-02T08:00:00.000Z" },
  "on": [
    { "rule": "max_daily_loss", "label": "Max daily loss", "value": 200 },
    { "rule": "require_stop_loss", "label": "Stop loss on every trade", "value": true }
  ],
  "pending_loosening": null
}
```

When a loosening is queued, `pending_loosening` is `{ "loosened": ["max_trades_per_day"], "effective_at": "..." }`.

### killjoy_tighten_rules

Agents may only make rules stricter. Anything looser is refused.

| Input | Type | Meaning |
|---|---|---|
| `rules` | object | A partial rulebook, for example `{"max_trades_per_day": 2}` |

```json
{ "rules": { "max_trades_per_day": 2 } }
```
```json
{ "ok": true, "result": "applied", "tightened": ["max_trades_per_day"], "hash": "c40e7721" }
```

A looser change:

```json
{ "rules": { "max_trades_per_day": 10 } }
```
```json
{
  "ok": false,
  "error": "agents_cannot_loosen",
  "loosened": ["max_trades_per_day"],
  "detail": "Agents can only make rules stricter. A human can loosen from the terminal, with a 24 h cooling-off."
}
```

Other results: `{"ok":true,"result":"unchanged",...}`, `invalid_rules` (with a `detail` list) and
`not_sealed` (there is no rulebook yet, and an agent cannot create one).

### killjoy_kill_switch

Blocks every order until the next day reset. It cannot be undone that day.

| Input | Type | Meaning |
|---|---|---|
| `reason` | string | Why it was pulled |

```json
{ "reason": "Three failed fills in a row and the price feed looks wrong." }
```
```json
{ "locked": true, "until": "2026-12-03T00:00:00.000Z" }
```

After this, `killjoy_check_trade` returns `blocked` with `rule: "kill_switch"`.

### killjoy_journal_stats

| Input | Type | Meaning |
|---|---|---|
| `days` | integer 1 to 365 | Look-back in trading days. Default 30 |

```json
{
  "since": "2026-11-03",
  "discipline_score": 81,
  "followed_the_plan": { "trades": 18, "pnl": 412.5, "win_pct": 55.56 },
  "broke_a_rule": { "trades": 3, "pnl": -140, "win_pct": 0 },
  "cost_of_breaking_rules": [ { "rule": "moved_stop", "label": "moved_stop", "trades": 2, "pnl": -110 } ],
  "orders_blocked": 7,
  "blocked_by_rule": { "max_risk_per_trade": 4, "require_thesis_chars": 3 },
  "days_traded": 12,
  "clean_days": 9
}
```

The discipline score is 60% the share of closed trades that broke no rule plus 40% the share of days
with no such trade. With no closed trades it is `100`. A trade counts as having broken a rule only if the
agent reported it through `broke` or `moved_stop`. `orders_blocked` counts every check that did not return
`allowed`, which includes `needs_human`.

### killjoy_journal_history

| Input | Type | Meaning |
|---|---|---|
| `days` | integer 1 to 365 | Look-back. Default 7 |
| `type` | `check`, `open`, `close`, `kill_switch`, `rules` | Filter |
| `limit` | integer 1 to 500 | Default 100 |

Returns the raw entries, newest first. Each has `ts` (milliseconds), `day` and `type`, plus fields for that
type.

```json
[
  { "ts": 1796209000000, "day": "2026-12-02", "type": "close", "id": "98123401", "pnl": -25, "how": "stop_loss", "broke": [] },
  { "ts": 1796208000000, "day": "2026-12-02", "type": "check", "symbol": "EURUSD", "side": "buy", "risk": 25,
    "allowed": true, "decision": "allowed", "rules": [] }
]
```

### Prompt: killjoy_review_my_day

A prompt template the user can run from the client. It asks the model to call `killjoy_status`,
`killjoy_journal_stats` (1 and 30 days) and `killjoy_journal_history` (1 day), lead with whether the plan
was followed, name every rule broken or attempted and what it cost, compare the day with the 30-day
numbers, and end with one thing to do tomorrow.

## Recommended agent loop

```
1. killjoy_status                      -> if locked, stop and tell the user why
2. decide on a trade
3. killjoy_check_trade(order)
     allowed      -> place the order
     needs_human  -> ask the user, wait for a yes, then place it
     blocked      -> report the rules to the user and stop. Do not retry with changed numbers
4. place the order with the broker
5. killjoy_record_open(id, order)      -> right after the fill
6. ... position runs ...
7. killjoy_record_close(id, pnl, how)  -> as soon as it closes
8. killjoy_journal_stats               -> at the end of the day, or use the review prompt
```

Practical guidance:

- Record every fill and every close. The day's numbers (P&L, trade count, loss streak, open positions) are
  built only from what is recorded. If the agent skips `killjoy_record_close`, the loss limits will not see
  the loss.
- Always include `risk` (account currency lost if the stop is hit) when `max_risk_per_trade` or
  `max_daily_loss` is on, and `entry`, `stop_loss` and `take_profit` for the reward:risk check.
- Never loop on a `blocked` answer. Changing the numbers just to pass a check defeats the purpose, and
  `max_orders_per_minute` counts the attempts.
- Pull the kill switch when something looks wrong (bad fills, a stale price feed, a looping strategy).

## Link to the desktop app

If the KILLJOY desktop agent is running on the same PC, the server reads `GET /v1/state` from it (short
timeout, read-only). If the desktop is locked, every check returns `blocked` with `rule: "desktop_lock"`,
and `killjoy_status` shows `desktop_app: "locked"`. A desktop that merely has no rulebook yet
(`no_rulebook`) does not block agents. If the desktop agent is not installed or not reachable, nothing
changes. The MCP server never changes the desktop rulebook. The agent rulebook is separate and is stored in
`agent-rules.json` under `KILLJOY_HOME`.

## Files

| File (in `KILLJOY_HOME`, default `~/.killjoy`) | Content |
|---|---|
| `agent-rules.json` | `{ sealed: {rules, hash, sealed_at}, pending: {rules, hash, loosened, effective_at} }` |
| `agent-journal.jsonl` | One JSON line per event: `check`, `open`, `close`, `kill_switch`, `rules` |

These files are plain text and are not encrypted. Nothing is uploaded.

## Honest limits

- It is a check the agent agrees to call. An agent that ignores it, or code that places orders directly
  with the broker API, is not stopped.
- The rules file and journal are ordinary files owned by the user running the agent. An agent with file
  access to that folder could edit them. The sealing and cooling-off protect against changes through the
  tools, not against direct file access.
- The numbers come from what the agent records. KILLJOY does not read the broker account. If fills and
  closes are not recorded, the limits cannot see them.
- `trading_hours` and the day reset use the machine's local time. There are no time zones or session names
  here, unlike the desktop rulebook.
- For a lock that cannot be skipped, run the desktop agent. It closes trading apps and blocks trading
  sites at the operating-system level, and the MCP server follows its lock state. See
  [architecture.md](architecture.md).
