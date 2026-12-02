# Roadmap

What is planned for KILLJOY. Items are intentions, not promises, and the order can change.
What exists today is in the [README](README.md) and the [changelog](CHANGELOG.md).

## Shipped (v0.1.0)

- [x] Rust Windows lock service with sealed rulebook, hosts-file and process blocking, encrypted local data
- [x] Tauri desktop app: rules, connect, today, history, lock screen, tray icon
- [x] MetaTrader 5 bridge (`KilljoyBridge`)
- [x] Local HTTP API on `127.0.0.1:47600`
- [x] MCP server for AI trading agents: `allowed` / `blocked` / `needs_human`, stricter-only changes, kill switch, journal
- [x] macOS lock service, app and installer (`KILLJOY.pkg`, Apple silicon and Intel)

## Next

- [ ] Signed Windows installer
- [ ] npm package for the MCP server (`npx` install)

## Later

- [ ] More platform bridges, such as cTrader and NinjaTrader

## Feedback

Tell us what would help: [open an issue](https://github.com/zyadhajaji/killjoy/issues/new/choose).
