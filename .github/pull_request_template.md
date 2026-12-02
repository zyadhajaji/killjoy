## What this changes

<!-- One or two sentences, and the reason. -->

## Component

- [ ] Desktop agent (`software/desktop-agent`)
- [ ] Desktop app (`software/app`)
- [ ] MT5 EA (`software/mt5-ea`)
- [ ] killjoy-mcp (`mcp`)
- [ ] Examples or docs

## Checks

- [ ] `cargo test` and `cargo test --features free` pass (agent changes)
- [ ] `npm test` passes in `mcp/` (MCP changes)
- [ ] `node --check` passes on `software/app/ui/app.js` (UI changes)
- [ ] New behaviour has a test, or I explain why not
- [ ] A change that could make rules looser, or make a lock easier to skip, is called out below

## Notes for the reviewer
