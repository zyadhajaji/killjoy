#!/usr/bin/env node
// KILLJOY MCP server: sealed risk rules for AI trading agents + a discipline journal.
//
//   node src/index.js                     stdio MCP server (what Claude, Cursor, etc. launch)
//   node src/index.js rules                 show the rulebook
//   node src/index.js rules set rules.json  seal / change the rules (human only, 24 h to loosen)
//   node src/index.js rules cancel          drop a queued loosening
//   node src/index.js rules example         print an example rules.json
import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { checkTrade, dayState, stats, activeRules, label, blankRules, nextReset } from "./engine.js";
import { loadStore, rulesInForce, submitRules, cancelPending, readJournal, appendJournal, home } from "./store.js";
import { desktopLock } from "./desktop.js";

const VERSION = "0.1.0";
const json = (v) => ({ content: [{ type: "text", text: JSON.stringify(v, null, 2) }] });

const EXAMPLE = {
  max_daily_loss: 200, max_trades_per_day: 3, max_consecutive_losses: 2, daily_profit_target: 300,
  trading_hours: { start: "08:00", end: "16:30", days: ["mon", "tue", "wed", "thu", "fri"] },
  max_risk_per_trade: 50, require_stop_loss: true, min_reward_risk: 1.5, max_open_positions: 2,
  allowed_symbols: ["EURUSD", "GBPUSD", "XAUUSD"], cooldown_after_loss_min: 15,
  require_thesis_chars: 40, max_orders_per_minute: 3, human_approval_above_risk: 100, no_averaging_down: true,
};

/* ---------------- CLI (the human side) ---------------- */
const [cmd, sub, arg] = process.argv.slice(2);
if (cmd === "rules") {
  if (sub === "example") { console.log(JSON.stringify(EXAMPLE, null, 2)); process.exit(0); }
  if (sub === "cancel") { console.log(cancelPending()); process.exit(0); }
  if (sub === "set") {
    if (!arg) { console.error("usage: killjoy-mcp rules set <rules.json>"); process.exit(1); }
    const out = submitRules(JSON.parse(fs.readFileSync(arg, "utf8")), "human");
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.ok ? 0 : 1);
  }
  const st = loadStore();
  console.log(JSON.stringify({ home: home(), sealed: st.sealed, pending: st.pending }, null, 2));
  process.exit(0);
}
if (cmd === "--version" || cmd === "-v") { console.log(VERSION); process.exit(0); }

/* ---------------- MCP server (the agent side) ---------------- */
const server = new McpServer(
  { name: "killjoy", version: VERSION },
  {
    instructions:
      "KILLJOY enforces the trading rules a human sealed while calm. Before EVERY order call killjoy_check_trade and only place the order if decision is 'allowed'. " +
      "If it is 'needs_human', ask the user and wait. If 'blocked', do not retry with tweaked numbers to get around a rule; tell the user which rule and stop. " +
      "After placing an order call killjoy_record_open; when it closes call killjoy_record_close. Agents can make rules stricter, never looser.",
  }
);

function current() {
  const st = loadStore();
  return { st, rules: rulesInForce(st), journal: readJournal() };
}
const orderShape = {
  symbol: z.string().describe("e.g. EURUSD, XAUUSD, NQ, BTCUSDT"),
  side: z.enum(["buy", "sell"]),
  lots: z.number().nonnegative().optional().describe("position size in lots/contracts/units"),
  entry: z.number().positive().optional(),
  stop_loss: z.number().positive().optional(),
  take_profit: z.number().positive().optional(),
  risk: z.number().nonnegative().optional().describe("account currency lost if the stop is hit"),
  thesis: z.string().optional().describe("why this trade, in plain words"),
};

server.registerTool("killjoy_check_trade", {
  title: "Check an order against the sealed rules",
  description: "Call before EVERY order. Returns decision allowed | blocked | needs_human, the rules involved, warnings and what's left of today's budget. Every check is logged.",
  inputSchema: orderShape,
}, async (order) => {
  const { st, rules, journal } = current();
  if (!st.sealed) return json({ decision: "blocked", reasons: [{ rule: "no_rulebook", detail: "No rules sealed yet. A human runs: node mcp/src/index.js rules set rules.json" }] });
  const ext = await desktopLock();
  const res = checkTrade(rules, journal, order, new Date(), ext);
  appendJournal({ type: "check", symbol: order.symbol, side: order.side, risk: order.risk, allowed: res.decision === "allowed", decision: res.decision, rules: res.reasons.map((r) => r.rule) }, new Date(), rules);
  return json(res);
});

server.registerTool("killjoy_record_open", {
  title: "Record an order that was placed",
  description: "Call right after an order fills. Use the broker's position or order id.",
  inputSchema: { id: z.string(), ...orderShape, broke: z.array(z.string()).optional().describe("rule ids knowingly broken, if any (honesty helps the journal)") },
}, async (o) => {
  const { rules } = current();
  const e = appendJournal({ type: "open", ...o, symbol: o.symbol.toUpperCase(), broke: o.broke || [] }, new Date(), rules);
  return json({ recorded: true, day: e.day });
});

server.registerTool("killjoy_record_close", {
  title: "Record a closed position",
  description: "Call when a position closes, with its realised P&L in account currency (negative = loss).",
  inputSchema: {
    id: z.string(), pnl: z.number(),
    how: z.enum(["stop_loss", "take_profit", "manual", "other"]).optional(),
    moved_stop: z.boolean().optional().describe("was the stop moved further away while in the trade?"),
    note: z.string().optional(),
  },
}, async (c) => {
  const { rules, journal } = current();
  const broke = c.moved_stop ? ["moved_stop"] : [];
  appendJournal({ type: "close", ...c, broke }, new Date(), rules);
  const s = dayState(readJournal(), rules, new Date());
  const hit = rules.max_daily_loss > 0 && -s.realised >= rules.max_daily_loss;
  return json({ recorded: true, day_pnl: Math.round(s.realised * 100) / 100, losses_in_a_row: s.streak, day_over: hit || (rules.daily_profit_target > 0 && s.realised >= rules.daily_profit_target), journal_entries: journal.length + 1 });
});

server.registerTool("killjoy_status", {
  title: "Today's status",
  description: "Locked or open, today's P&L, trades used, losses in a row, open positions, next reset.",
  inputSchema: {},
}, async () => {
  const { st, rules, journal } = current();
  const now = new Date(), s = dayState(journal, rules, now), ext = await desktopLock();
  const probe = checkTrade(rules, journal, { symbol: rules.allowed_symbols[0] || "X", side: "buy" }, now, ext);
  const accountBlocks = probe.reasons.filter((r) => !["allowed_symbols", "require_stop_loss", "max_risk_per_trade", "min_reward_risk", "require_thesis_chars", "max_position_lots"].includes(r.rule));
  return json({
    sealed: !!st.sealed, locked: !st.sealed || accountBlocks.length > 0, why: accountBlocks,
    day: s.day, pnl: Math.round(s.realised * 100) / 100, trades: s.trades, losses_in_a_row: s.streak,
    open_positions: s.open.map((p) => ({ id: p.id, symbol: p.symbol, side: p.side, risk: p.risk })),
    next_reset: nextReset(now, rules.day_reset).toISOString(), desktop_app: ext ? (ext.locked ? "locked" : "open") : "not running",
  });
});

server.registerTool("killjoy_get_rules", {
  title: "The rules in force",
  description: "The sealed rulebook, which rules are on, and any loosening waiting out its cooling-off.",
  inputSchema: {},
}, async () => {
  const { st, rules } = current();
  return json({ sealed: st.sealed ? { hash: st.sealed.hash, sealed_at: st.sealed.sealed_at } : null, on: activeRules(rules).map((k) => ({ rule: k, label: label(k), value: rules[k] })), pending_loosening: st.pending ? { loosened: st.pending.loosened, effective_at: st.pending.effective_at } : null });
});

server.registerTool("killjoy_tighten_rules", {
  title: "Make rules stricter",
  description: "Agents may only tighten (lower limits, add a stop-loss requirement, narrow hours or symbols). Anything looser is refused; a human can loosen from the terminal with a 24 h cooling-off.",
  inputSchema: { rules: z.record(z.string(), z.any()).describe(`partial rulebook, e.g. {"max_trades_per_day": 2}. Rule ids: ${Object.keys(blankRules()).join(", ")}`) },
}, async ({ rules }) => json(submitRules(rules, "agent")));

server.registerTool("killjoy_kill_switch", {
  title: "Stop trading for the rest of the day",
  description: "Blocks every order until the next day reset. Cannot be undone today. Use it when something is going wrong.",
  inputSchema: { reason: z.string() },
}, async ({ reason }) => {
  const { rules } = current();
  appendJournal({ type: "kill_switch", reason }, new Date(), rules);
  return json({ locked: true, until: nextReset(new Date(), rules.day_reset).toISOString() });
});

server.registerTool("killjoy_journal_stats", {
  title: "Discipline stats",
  description: "Discipline score, results when the plan was followed vs when a rule was broken, the cost of each broken rule, and orders KILLJOY blocked.",
  inputSchema: { days: z.number().int().min(1).max(365).optional().describe("look-back, default 30") },
}, async ({ days }) => {
  const { rules, journal } = current();
  return json(stats(journal, rules, new Date(), days || 30));
});

server.registerTool("killjoy_journal_history", {
  title: "Journal entries",
  description: "Raw journal: checks, opens, closes, kill switches and rule changes, newest first.",
  inputSchema: {
    days: z.number().int().min(1).max(365).optional(),
    type: z.enum(["check", "open", "close", "kill_switch", "rules"]).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  },
}, async ({ days, type, limit }) => {
  const since = Date.now() - (days || 7) * 86400000;
  const rows = readJournal().filter((e) => e.ts >= since && (!type || e.type === type)).reverse().slice(0, limit || 100);
  return json(rows);
});

server.registerPrompt("killjoy_review_my_day", {
  title: "Review my trading day",
  description: "An honest end-of-day review from the KILLJOY journal.",
}, () => ({
  messages: [{ role: "user", content: { type: "text", text:
    "Use killjoy_status, killjoy_journal_stats (days 1 and 30) and killjoy_journal_history (days 1) to review my trading day. " +
    "Lead with whether I followed my plan. Name every rule I broke or tried to break, what it cost, and how today compares with my 30-day numbers. " +
    "Be direct and kind. Process over P&L: a losing trade that followed the rules is a good trade. End with one thing to do tomorrow." } }],
}));

await server.connect(new StdioServerTransport());
