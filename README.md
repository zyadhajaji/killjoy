<div align="center">

<img src="docs/images/banner.svg" alt="KILLJOY. Follow your plan." width="100%">

**Sealed trading rules that lock your trading apps when you break them, for human traders and AI trading agents.**

[![CI](https://github.com/zyadhajaji/killjoy/actions/workflows/ci.yml/badge.svg)](https://github.com/zyadhajaji/killjoy/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zyadhajaji/killjoy)](https://github.com/zyadhajaji/killjoy/releases)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-0078D6)
![Rust](https://img.shields.io/badge/agent-Rust-orange)
![Tauri](https://img.shields.io/badge/app-Tauri%202-24C8DB)
![MCP](https://img.shields.io/badge/MCP-server-black)
![MT5](https://img.shields.io/badge/MetaTrader-5-blue)
![Local only](https://img.shields.io/badge/data-stays%20on%20your%20machine-33ff66)

[Quick start](#quick-start) · [Integrations](#integrations) · [Features](#features) · [Docs](docs/README.md) · [Examples](examples/README.md) · [MCP for AI agents](docs/mcp.md) · [Local API](docs/api.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md)

</div>

<p align="center"><img src="docs/images/app-today-locked.png" width="49%" alt="Today screen, locked after the max daily loss"> <img src="docs/images/app-rules.png" width="49%" alt="Rules screen"></p>

## What it does

You write your trading rules once, while you are calm, and **seal** them. KILLJOY then watches your
account every 500 ms. When a rule is broken it **locks**: your trading apps are closed, your trading
sites are blocked, and the lock survives restarts and reboots until the next day reset.

The same sealed rules are available to AI trading agents through an **MCP server**. The agent
asks before every order and gets `allowed`, `blocked` or `needs_human`. Agents can make rules
stricter. They can never make them looser.

| For human traders | For AI trading agents |
|---|---|
| Rules sealed up front, loosening waits 24 h | Rule check before every order |
| Locks apps and sites at the OS level | Stricter-only rule changes, kill switch |
| MetaTrader 5 bridge reports trades and P&L | Works with any MCP client |
| Discipline score and cost of each broken rule | Every check logged to a journal |

## Contents

[Quick start](#quick-start) · [Integrations](#integrations) · [Features](#features) · [How it works](#how-it-works) · [Rules](#rules) · [Editions](#editions) · [Security model](#security-model) · [Components](#components) · [Documentation](#documentation) · [Build and test](#build-and-test) · [Roadmap](#roadmap) · [FAQ](#faq) · [Feedback](#feedback)

## Quick start

**Desktop app (Windows and macOS)**

1. Install. This registers the lock service, generates a bridge token and locks down the data folder.
2. **Rules:** turn on your rules, pick values, then **Seal my rules**.
3. **Connect:** attach the MetaTrader 5 bridge with the token shown on the Connect screen.
4. **Today:** see whether trading is OPEN or LOCKED, P&L against your max loss, trades left and your discipline score.

If a rule breaks, the lock screen opens and your trading apps close until the countdown reaches the reset.
| | Download | Requirements |
|---|---|---|
| Windows | [**KILLJOY-Setup.exe**](https://github.com/zyadhajaji/killjoy/releases/latest/download/KILLJOY-Setup.exe) | Windows 10 and 11 |
| macOS | [**KILLJOY.pkg**](https://github.com/zyadhajaji/killjoy/releases/latest/download/KILLJOY.pkg) | macOS 10.15 or later, Apple silicon and Intel |

Run the installer and open **KILLJOY Free**. Details, file locations and uninstalling are in
[docs/installation.md](docs/installation.md).

**AI agent (MCP)**

```bash
git clone https://github.com/zyadhajaji/killjoy && cd killjoy/mcp && npm install
node src/index.js rules example > rules.json   # edit, then seal it (a human does this):
node src/index.js rules set rules.json
claude mcp add killjoy -- node "$PWD/src/index.js"
```

Other clients (Claude Desktop, Cursor): copy a ready config from [`examples/mcp-clients`](examples/mcp-clients).
A runnable agent loop is in [`examples/agent-loop`](examples/agent-loop).

## Integrations

| Integration | Direction | How it connects | Status |
|---|---|---|---|
| **MetaTrader 5** | Reports trades and P&L to KILLJOY, enforces trade rules inside MT5 | `KilljoyBridge` expert advisor. Files in MT5's `Common\Files` by default, or HTTP to `127.0.0.1:47600` | Available. [Setup](docs/mt5-setup.md) |
| **Claude Desktop** | AI agent asks KILLJOY before orders | MCP | Available. [Config](examples/mcp-clients/claude_desktop_config.json) |
| **Claude Code** | Same | `claude mcp add killjoy -- node ...` | Available. [Guide](examples/mcp-clients/claude-code.md) |
| **Cursor** | Same | MCP | Available. [Config](examples/mcp-clients/cursor-mcp.json) |
| **Any MCP client** | Same | MCP | Available. [Guide](docs/mcp.md) |
| **Local HTTP API** | Your own scripts and bridges | Loopback only, `127.0.0.1:47600` | Available. [Reference](docs/api.md) |
| cTrader, NinjaTrader | More platform bridges | | [Roadmap](ROADMAP.md) |

### MetaTrader 5

Attach `KilljoyBridge` to any chart and enter the bridge token. The bridge reports balance, equity,
realised and floating P&L, trade counts, closed trades and rule violations. It never sees your password.

### AI agents (MCP)

`killjoy-mcp` gives any MCP client these tools:

- `killjoy_check_trade`, which returns `allowed`, `blocked` or `needs_human` before every order
- `killjoy_record_open` and `killjoy_record_close`
- `killjoy_status` and `killjoy_get_rules`
- `killjoy_tighten_rules`: agents can only make rules stricter, never looser
- `killjoy_kill_switch`
- `killjoy_journal_stats` and `killjoy_journal_history`
- a `killjoy_review_my_day` prompt

If the desktop agent has locked the PC, agents are blocked too. Setup: [`mcp/README.md`](mcp/README.md).

### Local HTTP API

Loopback only. Read endpoints are open on loopback. Writes carry the bridge token generated at install. Full reference: [docs/api.md](docs/api.md).

<details>
<summary>Endpoints</summary>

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

</details>

## Features

| | |
|---|---|
| **Sealed rulebook** | Stricter changes apply at once. Looser changes wait at least 24 h, for a day reset. |
| **OS-level lock** | Closes blocklisted trading apps, blocks trading domains in the hosts file, re-applies the block if it is edited out. |
| **Survives restarts** | A persisted lock, day lock or cooldown comes back after a reboot. The service restarts itself if killed and refuses to stop during a lock. |
| **Escalation ladder** | Trade-rule breaks climb warn, cooldown, day lock. You configure the steps. |
| **Discipline tracking** | Each trade is marked as following the plan or breaking a rule. You get a discipline score, a clean-day streak and the cost of each broken rule. |
| **MetaTrader 5 bridge** | Reports account stats and enforces trade rules inside MT5. |
| **MCP server** | `allowed` / `blocked` / `needs_human` before every agent order, 16 rules, kill switch, journal. |
| **Local HTTP API** | Read state and stats, submit rulebooks, export CSV / XLSX / JSON. |
| **Private by design** | Data encrypted at rest, nothing uploaded, email reports off unless you opt in. |
| **Rulebook templates** | Ready-made rulebooks: prop firm evaluation, scalper, swing, strict AI agent. See [`examples/rulebooks`](examples/rulebooks). |

## How it works

```mermaid
flowchart LR
  MT5["MetaTrader 5<br/>KilljoyBridge EA"] -->|"account stats<br/>(files or HTTP)"| AGENT
  subgraph PC["Your PC or Mac"]
    AGENT["killjoy-agent<br/>background service<br/>rules, lock, stats"]
    APP["KILLJOY app<br/>Tauri window, tray,<br/>lock screen"]
    MCP["killjoy-mcp<br/>MCP server"]
    AGENT <-->|"HTTP 127.0.0.1:47600"| APP
    AGENT -->|"lock state"| MCP
  end
  AGENT -->|"closes trading apps<br/>blocks trading sites"| LOCK(["Trading locked"])
  AI["AI agent<br/>Claude, Cursor, any MCP client"] -->|"check before every order"| MCP
```

1. **Rules are sealed.** You choose your rules and seal them. Making a rule stricter applies at
   once. Making one looser only applies after a cooling-off of at least 24 h, at a day reset.
2. **The agent evaluates every 500 ms.** It combines live account numbers from the platform
   bridge with the sealed rulebook and the local time.
3. **A broken rule locks.** It latches a day lock until the next reset. While locked, blocklisted
   trading apps are closed and trading domains are blocked in the hosts file. The lock survives
   restarts and reboots.
4. **Every trade is tracked.** Each trade is marked as following the plan or breaking a rule.

More detail: [docs/architecture.md](docs/architecture.md).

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

Every field is documented in [docs/rules.md](docs/rules.md).

## Editions

These are compile-time builds (the Cargo feature `free`), not a setting.

| | Free | Full |
|---|---|---|
| Rules active at once | 3 | All |
| Stats look-back | 7 days | All of it |
| Sealing and unlocking | On screen | Cryptographically signed (HMAC) confirmation |

## Security model

- **Fails closed.** With no sealed rulebook, the system is LOCKED. A persisted lock, day lock or
  cooldown survives restarts. If someone edits the hosts block out, it is put back.
- **Privilege split.** The agent runs as a service. The app is unprivileged and never holds the
  token in page code. Standard users can read the config but can't change the rules or the state.
- **Data stays on your machine.** Data files are encrypted at rest (AES-256-GCM with a
  DPAPI-wrapped key), and nothing is uploaded. Email reports are off unless you opt in.
- **The service resists being stopped.** It restarts itself if killed, and refuses to stop while
  a lock is active.

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## Components

| Path | What | Stack |
|---|---|---|
| [`software/desktop-agent`](software/desktop-agent) | The lock service: rules engine, rulebook sealing, lock state machine, tracker, encrypted storage, export (CSV / XLSX / JSON) | Rust. Windows service, macOS LaunchDaemon |
| [`software/app`](software/app) | The window: rule setup, today's status, history, platform connection, lock screen, tray icon | Tauri 2, plain HTML/CSS/JS |
| [`software/mt5-ea`](software/mt5-ea) | MetaTrader 5 bridge: reports trades and P&L, and enforces trade rules inside MT5 | MQL5 |
| [`mcp`](mcp) | MCP server that puts sealed rules on AI trading agents, plus a journal | Node.js |
| [`software/lock-screen`](software/lock-screen) | The lock screen shown when a rule is broken | HTML/CSS/JS |

## Documentation

| | |
|---|---|
| [Architecture](docs/architecture.md) | Components, enforcement loop, lock states, storage |
| [Rules reference](docs/rules.md) | Every rule, tighten vs loosen, escalation, templates |
| [Desktop app](docs/desktop-app.md) | Every screen, step by step |
| [Installation](docs/installation.md) | Windows and macOS installers, file locations, updating, uninstalling |
| [MetaTrader 5 setup](docs/mt5-setup.md) | Install the bridge, what it reports and enforces |
| [Local HTTP API](docs/api.md) | Endpoints, auth, request and response examples |
| [MCP for AI agents](docs/mcp.md) | Client setup, tools, the recommended agent loop |
| [Troubleshooting](docs/troubleshooting.md) | Common problems and fixes |
| [Examples](examples/README.md) | MCP client configs, a runnable agent loop, API scripts, rulebooks |

## Build and test

```bash
# agent (Rust): tests for both editions
cd software/desktop-agent
cargo test && cargo test --features free
cargo build --release --features free

# app UI without building anything (fake agent)
cd software/app && node dev-server.mjs --mock          # --mock=locked | sealed | draft | empty

# app (Windows needs WebView2; on macOS add: --bundles app)
cd software/app/src-tauri && cargo tauri build

# MCP server
cd mcp && npm install && npm test
```

Windows releases are built by [`.github/workflows/windows-release.yml`](.github/workflows/windows-release.yml),
macOS releases by [`.github/workflows/mac-release.yml`](.github/workflows/mac-release.yml). Both install the
result on the runner and check that the lock service answers before uploading.
The [latest release](https://github.com/zyadhajaji/killjoy/releases/latest) has the desktop installers
(`KILLJOY-Setup.exe` for Windows, `KILLJOY.pkg` for macOS), the MCP server package (`killjoy-mcp.tgz`) and the examples (`examples.zip`).

## Roadmap

Planned, not yet available. Full list in [ROADMAP.md](ROADMAP.md).

- [x] Rust lock service, Tauri app, MetaTrader 5 bridge, local HTTP API
- [x] macOS lock service, app and installer
- [x] MCP server with sealed rules, kill switch and journal
- [ ] Signed Windows installer
- [ ] More platform bridges, such as cTrader and NinjaTrader
- [ ] npm package for the MCP server

## FAQ

<details>
<summary>Can an AI agent loosen its own rules?</summary>

No. Agents can only tighten rules through `killjoy_tighten_rules`. Loosening is done by a human from
the terminal and takes effect after a cooling-off of at least 24 h, at a day reset.
</details>

<details>
<summary>Can an agent get around the MCP check?</summary>

The MCP server is a rule check your agent agrees to call. An agent that ignores it, or code that
places orders directly, is not stopped by it. For a lock that cannot be skipped, run the desktop
agent, which closes trading apps and blocks trading sites at the OS level.
</details>

<details>
<summary>What does KILLJOY see of my account?</summary>

The MetaTrader 5 bridge reports balance, equity, P&L, trade counts, closed trades and rule
violations. It never sees your password. Data files are encrypted at rest and nothing is uploaded.
</details>

<details>
<summary>What happens if no rulebook is sealed?</summary>

The system fails closed and stays LOCKED until you seal one.
</details>

<details>
<summary>Does it need the desktop app to work with AI agents?</summary>

No. `killjoy-mcp` runs on its own and keeps its data in `~/.killjoy` (set `KILLJOY_HOME` to change it).
If the desktop app is installed and has locked the PC, agents are blocked too.
</details>

<details>
<summary>Which platforms are supported?</summary>

The lock service and app run on Windows 10 and 11 and on macOS 10.15 or later (Apple silicon and
Intel). The bridge is for MetaTrader 5. The MCP server needs Node.js 18 or newer. More bridges are on
the [roadmap](ROADMAP.md).
</details>

## Feedback

Issues and feedback are welcome: use [GitHub Issues](https://github.com/zyadhajaji/killjoy/issues).
Security reports go through [SECURITY.md](SECURITY.md). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).
KILLJOY is maintained by one person, so replies may take a little time.

This software enforces rules you set. It is not investment advice, and trading results are yours.
