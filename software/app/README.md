# KILLJOY Free: desktop app

Two processes, like the full product:

| | what | privileges |
|---|---|---|
| `killjoy-agent` (`../desktop-agent`, built with `--features free`) | the lock: closes trading apps, blocks trading sites, evaluates the rules | Windows service, LocalSystem |
| `killjoy-app` (this folder, Tauri 2) | window, tray icon, rule wizard, lock screen pop-up | normal user |

Closing or killing the app changes nothing: the agent keeps enforcing.

## Free edition (compile-time, `src/edition.rs` in the agent)

- no device: no pairing, no device link, rules are sealed on-screen
- at most **3 rules** on (`POST /v1/rulebook` answers `402 {"error":"free_limit"}`)
- stats look back **7 days** (`/v1/stats` → `history_from`; the data files are not trimmed)
- the free rule set in the wizard: max daily loss, max trades, losses in a row, trading hours,
  daily profit target, stop loss on every trade
- tightening applies now, loosening waits for the cooling-off (same code as the full version)
- weaker than the box on purpose: the unlock is a screen, an admin can stop the service

## Layout

```
app/
  dev-server.mjs      browser preview: proxies /api to the agent, or --mock[=locked|sealed|draft|empty]
  ui/                 the window (no build step): index.html, app.css, app.js, lock/ (lock screen)
  src-tauri/          Tauri shell: src/main.rs (commands agent, bridge_token, show_lock, reveal),
                      tauri.conf.json, capabilities/, icons/, mt5/KilljoyBridge.mq5 (bundled)
```

The UI never holds the bridge token: `agent` in `main.rs` reads it from
`C:\ProgramData\Killjoy\killjoy.toml` and adds it to POST bodies.

## Preview without building anything

```
node dev-server.mjs --mock            # fresh install (welcome, wizard)
node dev-server.mjs --mock=locked     # max-loss day lock with a countdown
node dev-server.mjs --mock=sealed     # rules sealed, trading open
```
Open http://127.0.0.1:5190 (`PORT=` to change). `#rules`, `#history`, `#connect` open a tab.

## Build (status 2026-12-02)

This PC has **Smart App Control on**, which blocks any unsigned compiler and any unsigned .exe,
so nothing here runs natively on it until it is signed. Builds run in WSL (Ubuntu, WSL1):

```
wsl -d Ubuntu -u root
cd /mnt/c/path/to/killjoy/software/desktop-agent
CARGO_TARGET_DIR=/root/kj-target cargo test --features free
CARGO_TARGET_DIR=/root/kj-target cargo build --release --features free --target x86_64-pc-windows-gnu
```

## Release (Certum, individual)

Builds run on GitHub (`.github/workflows/windows-release.yml`), signing runs on your PC with
Certum SimplySign (`software/scripts/sign-release.ps1`), because the key needs the phone code:

1. Actions → windows-release → stage `binaries`, tag `free-v0.1.0` → draft release with 2 unsigned exes
2. SimplySign Desktop: connect. Then `software\scripts\sign-release.ps1 -Tag free-v0.1.0`
3. Actions → windows-release → stage `installer`, same tag → installer built from the signed exes
4. `sign-release.ps1 -Tag free-v0.1.0 -Installer`, then publish the draft

The installer (NSIS, per-machine) installs the agent service through `src-tauri/windows/hooks.nsh`
→ `install-agent.ps1` (random bridge token, locked-down ProgramData ACL, auto-restart). Uninstall
is refused while a rule lock is running.

Not verified yet (no Windows build has run): the workflow itself, `cargo tauri bundle` reusing the
signed exes, the NSIS hooks. Fonts still load from Google Fonts (`ui/fonts/fonts.css`).
