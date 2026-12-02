# Changelog

## v0.1.0 - 2026-12-02

First public release.

### Added
- **Desktop agent** (Rust, Windows service) with the free edition: sealed rulebook, on-screen
  lock, local HTTP API on `127.0.0.1:47600`, hosts-file and process blocking, encrypted local data.
  The free edition allows up to 3 active rules and 7 days of stats.
- **Desktop app** (Tauri): rules, connection and today screens, tray icon, discipline stats.
- **MT5 bridge**: `KilljoyBridge` expert advisor reporting account stats to the agent.
- **Lock screen** shown when a rule is broken.
- **killjoy-mcp**: MCP server for AI trading agents with 16 rules, `allowed` / `blocked` /
  `needs_human` decisions, stricter-only changes by agents, a 24-hour cooling-off for loosening,
  a kill switch, and a discipline journal.

### Notes
- The Windows installer is pending code signing and is not part of this release yet.
