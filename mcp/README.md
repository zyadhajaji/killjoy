# killjoy-mcp

**Your AI trading agent has no max loss. Give it one it can't talk its way out of.**

`killjoy-mcp` is an [MCP](https://modelcontextprotocol.io) server that puts KILLJOY between an AI
agent and the order button. You seal the rules while you're calm. The agent has to ask before
every order and gets one of three answers: `allowed`, `blocked` or `needs_human`.

Agents can make the rules **stricter**. They can never make them looser. You can loosen a rule
from the terminal, and it only takes effect after a **24-hour cooling-off**. Neither a tilted
human nor a looping agent gets to rewrite the plan halfway through a session.

## What it enforces

| Account (per day) | Per order | For agents |
|---|---|---|
| Max daily loss (open risk counts) | Max risk per trade | Written thesis before every order |
| Max trades a day | Stop loss required, on the right side | Max orders a minute (runaway-loop brake) |
| Losses in a row | Minimum reward:risk | Human approval above a risk size |
| Daily profit target | Max position size | Kill switch until the day reset |
| Trading hours | Allowed symbols | No averaging down |
| Cooldown after a loss | Max open positions | Every check is logged |

It also keeps a journal. Ask your AI *"review my trading day"*, or call `killjoy_journal_stats`,
to get a discipline score, your results when you followed the plan against when you didn't, and
what each broken rule cost you.

## Set up

```bash
git clone https://github.com/zyadhajaji/killjoy && cd killjoy/mcp && npm install
node src/index.js rules example > rules.json   # edit it
node src/index.js rules set rules.json         # seal it (you, not the agent)
```

Then add the server to your MCP client. For example, Claude Desktop or Claude Code:

```json
{
  "mcpServers": {
    "killjoy": { "command": "node", "args": ["/path/to/killjoy/mcp/src/index.js"] }
  }
}
```

Claude Code: `claude mcp add killjoy -- node /path/to/killjoy/mcp/src/index.js`

## Tools

| Tool | What it does |
|---|---|
| `killjoy_check_trade` | **Call before every order.** Returns the decision, which rules are involved, warnings, and what's left of today's budget |
| `killjoy_record_open` / `killjoy_record_close` | Report fills and closes, so the daily numbers stay true |
| `killjoy_status` | Locked or open, today's P&L, trades used, losses in a row, next reset |
| `killjoy_get_rules` | The sealed rules and any loosening that's still waiting |
| `killjoy_tighten_rules` | Stricter only. Anything looser is refused |
| `killjoy_kill_switch` | No more orders until the reset |
| `killjoy_journal_stats` / `killjoy_journal_history` | Discipline score, the cost of each broken rule, blocked orders, the raw log |
| prompt `killjoy_review_my_day` | An honest end-of-day review |

## With the KILLJOY desktop app

If the [KILLJOY desktop app](../README.md) is installed and has locked your PC, your agents are
blocked too: a lock is a lock.

## Honest limits

This is a rule check your agent agrees to call. An agent that ignores it, or code that places
orders directly, isn't stopped. For a lock you can't get around, use KILLJOY on the desktop or
the KILLJOY box. Data stays on your machine in `~/.killjoy` (set `KILLJOY_HOME` to change it).
Nothing is uploaded.

Not financial advice. KILLJOY doesn't tell you what to trade, only when to stop.
