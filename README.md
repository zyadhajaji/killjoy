<div align="center">

# KILLJOY

### FOLLOW YOUR PLAN.

You know your rules. You break them anyway. **KILLJOY won't let you.**

A desk box, a desktop app and an AI-agent guardrail that lock your trading
the moment you break a rule you sealed while you were calm.

**[Website](https://killjoy-iota.vercel.app)** · **[Free desktop app](#killjoy-free-desktop)** · **[MCP for AI agents](mcp/)** · **[Batch 001: 50 numbered units](https://killjoy-iota.vercel.app/#offer)**

</div>

---

## Why

Most blown accounts aren't blown by a bad strategy. They're blown by *one more trade*: moving the
stop, revenge trading after two losses, giving back a green day because it's "house money".

KILLJOY is the stop you can't move:

1. **Write your plan, calm.** Max daily loss, max trades, losses in a row, trading hours, profit
   target, stop loss on every trade and more.
2. **Seal it.** Tightening works right away. Loosening waits until the reset after next (at least
   24 h), so a bad day can't rewrite your plan.
3. **Break it and it locks.** Your trading apps close and trading sites stop loading until the
   reset. No arguing, no "just this once".
4. **Follow it and it shows.** Discipline score, clean-day streaks, and the real cost of every rule
   you broke, worked out from your own trades.

## Three ways to use it

| | **KILLJOY box** | **KILLJOY Free** (desktop) | **killjoy-mcp** (AI agents) |
|---|---|---|---|
| What | A desk device with a lock you have to walk to | Windows app + background lock service | MCP server your trading agent calls before every order |
| Rules | 16 | 3 | 16, plus agent-only rules |
| Unlock | Only at the device | On-screen, at the reset | Agents can never loosen; a human waits 24 h to |
| History | Everything, Excel export | 7 days | Full journal on your machine |
| Price | Batch 001 from $119 | Free | Free |

## KILLJOY Free (desktop)

`software/app` (Tauri) + `software/desktop-agent` (Rust service, `--features free`).

- Pick 3 rules and seal them on-screen
- Connect MetaTrader 5 with the bundled bridge (`software/mt5-ea`). It never sees your password
  and can't place trades.
- Break a rule: MT5, cTrader, NinjaTrader, Tradovate, TradingView, Binance and more close, and
  trading sites stop loading until the reset
- Today's P&L, trades left, losses in a row, discipline score, 7-day history

**Download:** the signed Windows installer will appear in [Releases](../../releases).
Want it the day it's out? Get on the list at the [website](https://killjoy-iota.vercel.app/app.html).

## killjoy-mcp: rules for your AI trading agents

Your agent has no max loss. Give it one it can't talk its way out of.

```bash
git clone https://github.com/zyadhajaji/killjoy && cd killjoy/mcp && npm install
node src/index.js rules example > rules.json   # edit it, then seal it:
node src/index.js rules set rules.json
claude mcp add killjoy -- node "$PWD/src/index.js"
```

Before every order the agent gets `allowed`, `blocked` or `needs_human`. On top of the trading
rules it also enforces agent-only ones: a written thesis before each order, a runaway-loop brake
(max orders a minute), human approval above a risk size, and a kill switch. It keeps a journal
that answers *"review my trading day"*. **[Read more →](mcp/)**

## In this repo

```
site/                    the website (static, no build step)
software/app/            KILLJOY Free window: Tauri 2, ui/ is plain HTML/CSS/JS
software/desktop-agent/  the lock service (Rust): rules engine, rulebook sealing, tracker, MT5 bridge
software/mt5-ea/         MetaTrader 5 bridge (MQL5)
software/lock-screen/    the "you have died of one more trade" screen
mcp/                     killjoy-mcp, the MCP server for AI trading agents (Node)
```

Build and test notes: [software/app/README.md](software/app/README.md) and [mcp/README.md](mcp/README.md).

---

Built for traders who already know the rules. KILLJOY is a discipline tool, not financial advice:
it doesn't tell you what to trade, only when to stop. © KILLJOY. All rights reserved.
Instagram: [@wealthybruvs](https://instagram.com/wealthybruvs)
