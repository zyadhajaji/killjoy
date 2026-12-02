# Local HTTP API

The agent serves a small JSON API on the loopback interface. The desktop app, the MT5 bridge and the
MCP server use it. The routes are defined in `software/desktop-agent/src/bridge.rs` (`route()` and
`serve_export()`).

- **Address:** `http://127.0.0.1:47600`. Set with `[bridge] http_addr` in `killjoy.toml`. An empty
  string turns the HTTP server off.
- **Format:** JSON requests and responses. Request bodies are limited to 64 KiB.
- **Loopback only.** The server is meant for the same machine.

## Authentication

| Request | Where the token goes |
|---|---|
| `GET` endpoints (except export) | No token needed |
| `POST` endpoints | `"token"` field in the JSON body |
| `GET /v1/export` | `X-Killjoy-Token` header (or a `token` query parameter, for a plain download link) |

The token is `[bridge] token` in `C:\ProgramData\Killjoy\killjoy.toml`. The installer generates a random
one. The app shows it on the **Connect** screen. A wrong token returns `401 {"error":"bad_token"}`.

Two behaviours to be aware of:

- If the configured token is empty, the check is skipped and any value is accepted. The installer
  always sets a token.
- The token keeps other local software and web pages from posting fake data. It does not protect
  against the machine's administrator.

The read endpoints are open on loopback. They expose your rules, lock state and numbers to any local
process.

## Error format

Errors are `{"error": "<code>"}`, sometimes with extra fields.

| HTTP code | `error` | When |
|---|---|---|
| 400 | `bad_json` | The body is not valid JSON for this endpoint |
| 400 | `missing_rulebook` | `POST /v1/rulebook` without a `rulebook` object |
| 400 | `invalid_rulebook` | The rulebook failed validation. `detail` says why |
| 400 | `fmt must be csv, xlsx or json` | Bad `fmt` on export |
| 400 | `too_short`, `bad_wifi` | Device endpoints, see below |
| 401 | `bad_token` | Missing or wrong token |
| 402 | `free_limit` | Free edition: more than 3 rules switched on. Includes `max_rules` and `rules` |
| 404 | `not_found` | Unknown path or method |
| 500 | `xlsx_failed` | The XLSX export could not be built |

## Endpoints

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /v1/state` | none | Lock state, reasons, when it ends, plus the sealed trade rules |
| `POST /v1/report` | token in body | A platform bridge pushes account stats. Returns the same JSON as `/v1/state` |
| `GET /v1/rulebook` | none | Sealed, draft and pending rulebook |
| `POST /v1/rulebook` | token in body | Submit a rulebook: seal, tighten now, or queue a loosening |
| `POST /v1/rulebook/cancel` | token in body | Drop a queued loosening |
| `GET /v1/stats` | none | Discipline score, streaks, cost of breaking each rule |
| `GET /v1/accounts` | none | Today's numbers per connected account |
| `GET /v1/edition` | none | Edition and its limits |
| `GET /v1/export?fmt=csv\|xlsx\|json` | token header | Your data as a file |
| `GET /v1/events` | none | The most recent events (up to 200) |
| `GET /v1/device` | none | Device link view. Also reports `encrypted_at_rest` |
| `POST /v1/quotes` | token in body | Watchlist quote frame from a bridge |

### GET /v1/state

Returns the lock JSON. This is also the answer to every report. The trade-rule fields are only present
when a rulebook is sealed.

```bash
curl http://127.0.0.1:47600/v1/state
```

```json
{
  "rb": "450746e9",
  "sym": "EURUSD,GBPUSD,XAUUSD",
  "risk_pct": 1.0,
  "risk_amt": 0.0,
  "max_lots": 2.0,
  "sl_req": true,
  "sl_grace": 30,
  "min_rr": 1.5,
  "max_pos": 2,
  "no_add": true,
  "cd_min": 15,
  "news_b": 15,
  "news_a": 15,
  "ac": "",
  "week_dow": 1,
  "locked": true,
  "close_positions": false,
  "reasons": ["day_lock:max_loss 212.00/200.00 (mt5:5123)"],
  "day_reset_min": 0,
  "hold_until": 1796169600,
  "cooldown_until": 0,
  "since": 1796090000,
  "wl": "",
  "ts": 1796091234
}
```

| Field | Meaning |
|---|---|
| `locked` | `true` when there is at least one lock reason |
| `reasons` | The lock reasons, see [architecture.md](architecture.md#lock-reasons) |
| `close_positions` | Whether bridges should flatten open positions |
| `hold_until` | Unix time when the latched day lock ends. `0` when there is none |
| `cooldown_until` | Unix time when a running cooldown ends. `0` when none |
| `since` | Unix time the current lock began. `0` when open |
| `day_reset_min` | Minutes after local midnight when the day resets |
| `rb` | Hash of the sealed rulebook |
| `sym`, `risk_pct`, `risk_amt`, `max_lots`, `sl_req`, `sl_grace`, `min_rr`, `max_pos`, `no_add`, `cd_min`, `news_b`, `news_a` | The trade rules, flattened for the bridge |
| `ac` | Comma list of rule ids that have `auto_close` on |
| `week_dow` | First day of the week, `0` is Sunday |
| `wl` | Ticker watchlist (comma list) |
| `ts` | Server time in unix seconds |

### POST /v1/report

Used by platform bridges. The body is an account report. `source` and `account` are required, or the
report is silently ignored. Unknown fields are ignored and missing fields default to zero.

```bash
curl -X POST http://127.0.0.1:47600/v1/report \
  -H "Content-Type: application/json" \
  -d '{
    "token": "<bridge token>",
    "source": "mt5",
    "account": "5123",
    "server": "ICMarketsSC-Demo",
    "currency": "USD",
    "trades_opened": 2,
    "trades_closed": 1,
    "realized_pnl": -45.20,
    "floating_pnl": -7.50,
    "week_realized_pnl": -45.20,
    "open_positions": 1,
    "balance": 10235.00,
    "equity": 10227.50,
    "day_start_balance": 10280.20,
    "consecutive_losses": 1,
    "algo_enabled": true,
    "viol": [
      {"seq": 1, "rule": "no_sl", "ticket": 123456, "symbol": "EURUSD", "action": "closed", "ts": 1796090000}
    ],
    "closed": [
      {"id": 123455, "sym": "EURUSD", "lots": 0.5, "pnl": -45.2, "t": 1796089000,
       "risk": 50.0, "tag": "", "side": "buy", "entry": 1.0850, "exit": 1.0841, "sl": 1.0840, "tp": 1.0880}
    ]
  }'
```

Response: `200` with the lock JSON shown above. `401 bad_token` for a wrong token. `400 bad_json` if the
body does not parse.

| Field | Type | Meaning |
|---|---|---|
| `source` | string | Platform id, for example `mt5` |
| `account` | string | Account id. `source:account` identifies the account |
| `server`, `currency` | string | Informational |
| `trades_opened`, `trades_closed` | integer | Today's counts |
| `realized_pnl`, `floating_pnl` | number | Today's P&L, closed and open |
| `week_realized_pnl` | number | Week to date, today included |
| `open_positions` | integer | Positions open now |
| `balance`, `equity`, `day_start_balance` | number | Account values. `day_start_balance` is the base for percentage limits |
| `consecutive_losses` | integer | Current losing streak |
| `algo_enabled` | boolean | Algorithmic trading allowed |
| `viol` | list | Recent trade-rule violations: `seq` (increasing per account, used to de-duplicate), `rule` (`symbol`, `risk`, `lots`, `no_sl`, `rr`, `max_pos`, `add_loser`, `cooldown`, `news`), `ticket`, `symbol`, `action` (`closed`, `cancelled`, `reduced`, `logged`), `ts` |
| `closed` | list | Positions closed today, repeated in every report and de-duplicated by `id`. `pnl` is net of swap, commission and fees. `risk` is money at risk at entry, `0` means unknown |

The agent stores only the latest report per account. A report counts as live for `bridge_stale_s`
seconds.

### GET /v1/rulebook

```json
{
  "sealed": {
    "rulebook": { "version": 1, "name": "KILLJOY Free", "account": { "...": "..." }, "trade": { "...": "..." },
                  "ritual": { "...": "..." }, "escalation": { "...": "..." }, "custom": [] },
    "hash": "450746e9",
    "sealed_unix": 1796090000
  },
  "draft": null,
  "pending": {
    "rulebook": { "...": "..." },
    "hash": "9a1c03de",
    "requested_unix": 1796091000,
    "effective_unix": 1796256000,
    "loosened": ["account.max_daily_loss.amount"]
  }
}
```

`sealed` is the rulebook in force. `draft` is a first rulebook not yet confirmed (the full edition waits
for the device). `pending` is a loosening that is waiting out its cooling-off. Absent entries are
`null`.

### POST /v1/rulebook

Body: `{"token": "...", "rulebook": { ... }}`. The rulebook format is in [rules.md](rules.md).

```bash
curl -X POST http://127.0.0.1:47600/v1/rulebook \
  -H "Content-Type: application/json" \
  -d '{"token":"<bridge token>","rulebook":{"version":1,"name":"Mine","account":{"max_daily_loss":{"amount":200,"pct":0},"max_trades_per_day":3}}}'
```

Responses (`200`), tagged by `result`:

```json
{"result": "needs_seal", "hash": "450746e9", "rules": 2}
```
```json
{"result": "applied", "hash": "7f20a1c4", "tightened": ["account.max_trades_per_day"]}
```
```json
{"result": "pending", "hash": "9a1c03de", "effective_unix": 1796256000,
 "tightened": ["account.max_trades_per_day"], "loosened": ["account.max_daily_loss.amount"]}
```
```json
{"result": "unchanged"}
```

Errors:

```json
{"error": "invalid_rulebook", "detail": "account.day_reset: bad time '8' (want HH:MM): ..."}
```
```json
{"error": "free_limit", "max_rules": 3, "rules": 5}
```

In the Free edition the first rulebook is sealed immediately even though the response says `needs_seal`.
In the full edition it waits for confirmation on the paired device. See
[rules.md](rules.md#tighten-versus-loosen-and-cooling-off) for how results are decided.

### POST /v1/rulebook/cancel

Drop a queued loosening. Stricter changes that were already applied stay.

```bash
curl -X POST http://127.0.0.1:47600/v1/rulebook/cancel -d '{"token":"<bridge token>"}'
```
```json
{"cancelled": true}
```

`cancelled` is `false` if nothing was pending.

### GET /v1/stats

Statistics from the tracker. In the Free edition only the last 7 days are included and the response has
`history_from`.

```json
{
  "discipline_score": 71,
  "clean_day_streak": 2,
  "trades": {"total": 14, "compliant": 11, "compliant_pct": 78.6},
  "days": {"total": 6, "clean": 4, "clean_pct": 66.7},
  "cost_of_breaking": {
    "compliant": {"trades": 11, "pnl": 413.0, "win_pct": 54.5},
    "breaking": {"trades": 3, "pnl": -388.0, "win_pct": 0.0},
    "breaking_total_pnl": -388.0,
    "avg_pnl_gap": 74.0
  },
  "by_rule": [
    {"rule": "no_sl", "violations": 2, "trades": 2, "pnl": -292.0},
    {"rule": "max_trades", "violations": 1, "trades": 1, "pnl": -96.2}
  ],
  "good": [],
  "honour": {},
  "today": {"day": "2026-12-02", "trades": 2, "compliant": 2, "pnl": -52.7, "violations": []},
  "recent_violations": [],
  "edition": {"edition": "free", "max_rules": 3, "history_days": 7, "device": false},
  "history_from": "2026-11-26"
}
```

The exact shape of `good`, `honour` and the bucket objects follows `tracker.rs`. The discipline score
is the average of the share of compliant trades and the share of clean days. A trade is compliant when
it broke no rule. The values above are illustrative.

### GET /v1/accounts

One object per connected account, from the latest report, without `viol` and `closed`. `received_unix`
is when the agent got the report.

```json
[
  {
    "source": "mt5", "account": "5123", "server": "ICMarketsSC-Demo", "currency": "USD",
    "trades_opened": 2, "trades_closed": 1, "realized_pnl": -45.2, "floating_pnl": -7.5,
    "open_positions": 1, "balance": 10235.0, "equity": 10227.5, "day_start_balance": 10280.2,
    "consecutive_losses": 1, "week_realized_pnl": -45.2, "algo_enabled": true,
    "ts": 0, "received_unix": 1796091230
  }
]
```

### GET /v1/edition

```json
{"edition": "free", "max_rules": 3, "history_days": 7, "device": false}
```

The full edition returns `{"edition":"full","max_rules":null,"history_days":null,"device":true}`.

### GET /v1/export

Your data as a file. The token goes in the `X-Killjoy-Token` header.

```bash
curl -H "X-Killjoy-Token: <bridge token>" "http://127.0.0.1:47600/v1/export?fmt=xlsx" -o killjoy-export.xlsx
```

| `fmt` | Content | Content type |
|---|---|---|
| `csv` (default) | One row per trade | `text/csv; charset=utf-8` |
| `xlsx` | Sheets: Trades, Days, Violations, Journal, Summary | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` |
| `json` | Everything | `application/json` |

A successful response has `Content-Disposition: attachment; filename="killjoy-export.<fmt>"`, and an
`export` event is recorded. Errors: `401 bad_token`, `400` for a bad `fmt`, `500 xlsx_failed`.

The export is decrypted data. It leaves the encrypted store only through this authenticated call.

### GET /v1/events

```json
{"events": [
  {"ts": 1796091000, "event": "rule_breach", "detail": {"rule": "max_loss", "detail": "max_loss 212.00/200.00 (mt5:5123)", "until": 1796169600}},
  {"ts": 1796091001, "event": "locked", "detail": {"reasons": ["day_lock:max_loss 212.00/200.00 (mt5:5123)"]}}
]}
```

Event names include `locked`, `unlocked`, `rule_breach`, `rule_violation`, `kill_switch`,
`rulebook_change`, `rulebook_loosened`, `tamper_hosts` and `export`. The agent keeps the last 200 in
memory and appends every event to the encrypted `events.jsonl`.

### POST /v1/quotes

A watchlist frame from a bridge: `{"token", "q": [{"s","b","a","d","c"}], "news": {"cur","at","name"}}`.
Capped at 6 symbols. The agent stores it and only forwards it to a paired device in the full edition,
never while locked. Returns `{"ok":true}`.

## Device endpoints (full edition)

These exist for the paired-device flow of the full edition and are not used in the Free edition.

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /v1/device` | none | Device link view: `connected`, `state`, `reason`, `paired`, `pair_code`, `encrypted_at_rest` and more |
| `POST /v1/pair` | token in body | Start pairing. Answers `202 {"sent":true}` |
| `POST /v1/journal` | token in body | Send journal text (`{"token","text"}`) for the device unlock ritual. `400 too_short` if shorter than the required characters (default 40). `202 {"sent":true}`. The full text is kept in `journal.jsonl` |
| `POST /v1/pull` | token in body | Ask the device for its copy of the trade log. `202` |
| `POST /v1/wifi` | token in body | Send Wi-Fi credentials to the device once; they are not stored by the agent. `400 bad_wifi` for an invalid SSID or password |

## File transport

For MetaTrader 5 the same data also moves as files in `Common\Files`: the EA writes
`killjoy_mt5_<login>.json` (the report body) and the agent writes `killjoy_lock.json` (the lock JSON)
about once a second. See [mt5-setup.md](mt5-setup.md#transport-files-or-http).
