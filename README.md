# KILLJOY

[![CI](https://github.com/zyadhajaji/killjoy/actions/workflows/ci.yml/badge.svg)](https://github.com/zyadhajaji/killjoy/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zyadhajaji/killjoy?include_prereleases)](https://github.com/zyadhajaji/killjoy/releases)
![Rust](https://img.shields.io/badge/agent-Rust-orange) ![Tauri](https://img.shields.io/badge/app-Tauri%202-24C8DB) ![MCP](https://img.shields.io/badge/MCP-server-black) ![MT5](https://img.shields.io/badge/MetaTrader-5-blue)

**Rule enforcement for traders and AI trading agents.** You write your trading rules once and
seal them. KILLJOY watches your account and locks your trading apps and sites when a rule is
broken. It also gives your AI agents the same rules, through an MCP server.

<p align="center"><img src="docs/images/app-today-locked.png" width="49%" alt="Today screen, locked after the max daily loss"> <img src="docs/images/app-rules.png" width="49%" alt="Rules screen"></p>

**[Documentation](docs/README.md)** · **[Examples](examples/README.md)** · **[MCP for AI agents](docs/mcp.md)** · **[Local API](docs/api.md)** · **[Changelog](CHANGELOG.md)**

---

## How the system works

```
 MetaTrader 5 ──(KilljoyBridge EA)──┐
                                    ▼
                         ┌──────────────────────┐        ┌───────────────────┐
                         │   killjoy-agent      │◄──────►│  KILLJOY app      │
                         │   (Windows service)  │  HTTP  │  (Tauri window,   │
                         │ rules · lock · stats │ 127.0. │   tray, lock      │
                         └──────────┬───────────┘ 0.1    │   screen)         │
                                    │                    └───────────────────┘
          closes trading apps ◄─────┤
          blocks trading sites ◄────┘                ┌───────────────────┐
                                    ▲                │  killjoy-mcp      │◄── AI agent
                                    └── lock state ──│  (MCP server)     │    (Claude, Cursor, …)
                                                     └───────────────────┘
```

1. **Rules are sealed.** You choose your rules and seal them. Making a rule stricter applies at
   once. Making one looser only applies after a cooling-off of at least 24 h, at a day reset.
2. **The agent evaluates every 500 ms.** It combines live account numbers from the platform
   bridge with the sealed rulebook and the local time.
3. **A broken rule locks.** It latches a day lock until the next reset. While locked, blocklisted
   trading apps are closed and trading domains are blocked in the hosts file. The lock survives
   restarts and reboots.
4. **Every trade is tracked.** Each trade is marked as following the plan or breaking a rule.
   That gives a discipline score, a clean-day streak, and the cost of each broken rule from your
   own results.

## Components

| Path | What | Stack |
|---|---|---|
| [`software/desktop-agent`](software/desktop-agent) | The lock service: rules engine, rulebook sealing, lock state machine, tracker, encrypted storage, export (CSV / XLSX / JSON) | Rust, Windows service |
| [`software/app`](software/app) | The window: rule setup, today's status, history, platform connection, lock screen, tray icon | Tauri 2, plain HTML/CSS/JS |
| [`software/mt5-ea`](software/mt5-ea) | MetaTrader 5 bridge: reports trades and P&L, and enforces trade rules inside MT5 | MQL5 |
| [`mcp`](mcp) | MCP server that puts sealed rules on AI trading agents, plus a journal | Node.js |
| [`software/lock-screen`](software/lock-screen) | The lock screen shown when a rule is broken | HTML/CSS/JS |
| [`site`](site) | Website | Static HTML/JS |

## Rules

| Account (per day) | Per trade (MT5 bridge) | AI agents only (MCP) |
|---|---|---|
| Max daily loss (amount or %) | Max risk per trade | Written reasoning before each order |
| Max trades a day | Stop loss required (with a grace period) | Max orders a minute (runaway-loop brake) |
| Losses in a row | Minimum reward:risk | Human approval above a risk size |
| Weekly loss | Max lot size | Kill switch until the day reset |
| Daily profit target | Max open positions | |
| Trading hours (named sessions, time zones) | Allowed symbols | |
| Flat time | No adding to a loser | |
| | Cooldown after a loss | |
| | News blackout | |

Trade-rule breaks climb an escalation ladder you configure: **warn → cooldown → day lock**.

**Editions.** These are compile-time builds (the Cargo feature `free`), not a setting:

| | Free | Full |
|---|---|---|
| Rules active at once | 3 | All |
| Stats look-back | 7 days | All of it |
| Sealing and unlocking | On screen | Signed by a paired device |

## Connections

### MetaTrader 5
Attach `KilljoyBridge` to any chart and enter the bridge token. The app shows it on the
**Connect** screen.

- The default transport is files in MT5's `Common\Files` folder, so MT5 needs no setup.
- HTTP to `127.0.0.1:47600` is optional, and needs the URL allowed in MT5's WebRequest settings.
- The bridge reports balance, equity, realised and floating P&L, trade counts, closed trades and
  rule violations. It never sees your password.

### Local HTTP API (loopback only)
Read endpoints are open on loopback. Writes carry the bridge token generated at install. Full reference: [docs/api.md](docs/api.md).

| Endpoint | Purpose |
|---|---|
| `GET /v1/state` | Lock state, reasons, when the lock ends |
| `GET /v1/rulebook` · `POST /v1/rulebook` | Sealed, draft and pending rulebook · submit (seal, tighten now, or queue a loosening) |
| `POST /v1/rulebook/cancel` | Drop a queued loosening |
| `GET /v1/stats` | Discipline score, streaks, cost of breaking each rule |
| `GET /v1/accounts` | Today's numbers per connected account |
| `GET /v1/edition` | Free or full, with its limits |
| `GET /v1/export?fmt=csv\|xlsx\|json` | Your data as a file |
| `POST /v1/report` | Platform bridges push account stats here |

### AI agents (MCP)
`killjoy-mcp` gives any MCP client these tools:

- `killjoy_check_trade`, which returns `allowed`, `blocked` or `needs_human` before every order
- `killjoy_record_open` and `killjoy_record_close`
- `killjoy_status` and `killjoy_get_rules`
- `killjoy_tighten_rules`: agents can only make rules stricter, never looser
- `killjoy_kill_switch`
- `killjoy_journal_stats` and `killjoy_journal_history`
- a `killjoy_review_my_day` prompt

If the desktop agent has locked the PC, agents are blocked too. Setup is in [`mcp/README.md`](mcp/README.md).

## Using it

**Desktop app**
1. Install. This registers the agent service, generates a bridge token and locks down the data
   folder.
2. **Rules:** turn on your rules and pick values, then **Seal my rules**.
3. **Connect:** add the MT5 bridge with the token.
4. **Today:** see whether trading is OPEN or LOCKED, today's P&L against your max loss, trades
   left, losses in a row, and your discipline score.
5. If a rule breaks, the lock screen opens and your trading apps close until the countdown
   reaches the reset.

**AI agent**
```bash
git clone https://github.com/zyadhajaji/killjoy && cd killjoy/mcp && npm install
node src/index.js rules example > rules.json   # edit, then seal (a human does this):
node src/index.js rules set rules.json
claude mcp add killjoy -- node "$PWD/src/index.js"
```

## Security model

- **Fails closed.** With no sealed rulebook, the system is LOCKED. A persisted lock, day lock or
  cooldown survives restarts. If someone edits the hosts block out, it is put back.
- **Privilege split.** The agent runs as a service. The app is unprivileged and never holds the
  token in page code. Standard users can read the config but can't change the rules or the state.
- **Data stays on your machine.** Data files are encrypted at rest (AES-256-GCM with a
  DPAPI-wrapped key), and nothing is uploaded. Email reports are off unless you opt in.
- **The service resists being stopped.** It restarts itself if killed, and refuses to stop while
  a lock is active.

## Documentation

| | |
|---|---|
| [Architecture](docs/architecture.md) | Components, enforcement loop, lock states, storage |
| [Rules reference](docs/rules.md) | Every rule, tighten vs loosen, escalation, templates |
| [Desktop app](docs/desktop-app.md) | Every screen, step by step |
| [MetaTrader 5 setup](docs/mt5-setup.md) | Install the bridge, what it reports and enforces |
| [Local HTTP API](docs/api.md) | Endpoints, auth, request and response examples |
| [MCP for AI agents](docs/mcp.md) | Client setup, tools, the recommended agent loop |
| [Troubleshooting](docs/troubleshooting.md) | Common problems and fixes |

**Examples:** MCP client configs, a runnable AI-agent loop, HTTP API scripts and ready-made rulebooks in [`examples/`](examples).

## Build and test

```bash
# agent (Rust): tests for both editions
cd software/desktop-agent
cargo test && cargo test --features free
cargo build --release --features free

# app UI without building anything (fake agent)
cd software/app && node dev-server.mjs --mock          # --mock=locked | sealed | draft | empty

# app (Windows, needs WebView2)
cd software/app/src-tauri && cargo tauri build

# MCP server
cd mcp && npm install && npm test
```

Windows releases are built by [`.github/workflows/windows-release.yml`](.github/workflows/windows-release.yml)
and code-signed before publishing. Downloads appear under [Releases](https://github.com/zyadhajaji/killjoy/releases)
when they're ready.
