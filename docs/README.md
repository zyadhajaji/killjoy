# KILLJOY documentation

KILLJOY is rule-enforcement software for traders. You write your trading rules once and seal
them. A background service (Windows and macOS) watches your account and locks your trading apps and sites when a rule is
broken. An MCP server gives AI trading agents the same discipline.

For a short overview of the project, start with the [root README](../README.md). Planned work is in the [roadmap](../ROADMAP.md) and released changes are in the [changelog](../CHANGELOG.md). Copy-and-adapt configs, scripts and rulebooks are in [examples](../examples/README.md).

| Document | What it covers |
|---|---|
| [installation.md](installation.md) | Installing on Windows and macOS: what the installer does, where files live, updating and uninstalling. |
| [architecture.md](architecture.md) | Components, the process and privilege split, the 500 ms enforcement loop, the lock state machine and lock reasons, persistence, fail-closed behaviour, data files and encryption, editions. |
| [rules.md](rules.md) | Full rulebook reference: every field with type, meaning and example. Tightening versus loosening, cooling-off, the escalation ladder and the bundled templates. |
| [desktop-app.md](desktop-app.md) | Using the desktop app screen by screen: Today, Rules, History, Connect, the lock screen and the tray icon. |
| [mt5-setup.md](mt5-setup.md) | Step-by-step MetaTrader 5 bridge setup, file transport versus HTTP, what the bridge reports and enforces, troubleshooting. |
| [api.md](api.md) | Reference for the local HTTP API on `127.0.0.1:47600`: endpoints, authentication, request and response examples, error codes. |
| [mcp.md](mcp.md) | Guide for AI agents: install, sealing rules, client configuration, every tool with example calls, the recommended agent loop and the honest limits. |
| [troubleshooting.md](troubleshooting.md) | Common problems and fixes: service not running, app shows OFFLINE, MT5 not reporting, token mismatch, locked and cannot uninstall, SmartScreen and Smart App Control, macOS. |

## Where things live in the repository

| Path | Component |
|---|---|
| `software/desktop-agent` | Rust lock service (Windows service, macOS LaunchDaemon): rules engine, rulebook store, lock state machine, tracker, encrypted storage, export |
| `software/app` | Tauri desktop app. The UI is in `software/app/ui` |
| `software/mt5-ea/KilljoyBridge.mq5` | MetaTrader 5 bridge Expert Advisor |
| `software/lock-screen` | Stand-alone copy of the lock screen (the app bundles its own copy in `software/app/ui/lock`) |
| `mcp` | MCP server for AI trading agents |
