// A toy trading agent that asks KILLJOY before every order.
//
// The broker is fake. The point is the loop:
//   check_trade -> (allowed) place -> record_open -> ... -> record_close
// and what the agent does with each answer: allowed, needs_human, blocked.
//
// Run:   npm install && npm start      (from this folder)
// Env:   KILLJOY_HOME      where the sealed rules and journal live (default ~/.killjoy)
//        KILLJOY_MCP_PATH  path to mcp/src/index.js (default: ../../mcp/src/index.js)
//        MAX_ORDERS        stop after this many attempts (default 15)
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = process.env.KILLJOY_MCP_PATH || path.resolve(here, "../../mcp/src/index.js");
const MAX_ORDERS = Number(process.env.MAX_ORDERS || 15);

// --- fake broker -----------------------------------------------------------
let nextId = 1;
const broker = {
  place(o) { return { id: `FAKE-${nextId++}`, ...o }; },
  // Random outcome: about 45% winners, risk-reward 1.6. Result in account currency.
  close(pos) {
    const win = Math.random() < 0.45;
    return { pnl: win ? pos.risk * 1.6 : -pos.risk, how: win ? "take_profit" : "stop_loss" };
  },
};

// --- MCP helper ------------------------------------------------------------
const client = new Client({ name: "example-agent", version: "0.1.0" });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: { ...process.env },
}));

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  return JSON.parse(res.content[0].text);
}
const line = (s) => console.log(s);

// --- the agent -------------------------------------------------------------
const SYMBOLS = ["EURUSD", "GBPUSD"];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function proposeOrder() {
  const symbol = pick(SYMBOLS);
  const side = pick(["buy", "sell"]);
  const entry = symbol === "EURUSD" ? 1.085 : 1.27;
  const dist = 0.002;
  return {
    symbol, side, lots: 0.1, entry,
    stop_loss: side === "buy" ? entry - dist : entry + dist,
    take_profit: side === "buy" ? entry + dist * 1.6 : entry - dist * 1.6,
    risk: 40,
    thesis: "Example setup: pullback to a level that held earlier today, stop beyond the swing.",
  };
}

const status0 = await call("killjoy_status");
line(`start: locked=${status0.locked} day=${status0.day} pnl=${status0.pnl} trades=${status0.trades}`);

let stopped = "reached MAX_ORDERS";
for (let i = 1; i <= MAX_ORDERS; i++) {
  const order = proposeOrder();
  const check = await call("killjoy_check_trade", order);
  const why = (check.reasons || []).map((r) => r.rule).join(", ");
  line(`#${i} ${order.side} ${order.symbol} risk=${order.risk}: ${check.decision}${why ? ` (${why})` : ""}`);

  if (check.decision === "blocked") {
    // Do not retry with tweaked numbers. Report and stop.
    for (const r of check.reasons || []) line(`    ${r.rule}: ${r.detail}`);
    stopped = "blocked by KILLJOY";
    break;
  }
  if (check.decision === "needs_human") {
    line("    needs a human to approve; this example stops here");
    stopped = "waiting for a human";
    break;
  }

  const pos = broker.place(order);
  await call("killjoy_record_open", { id: pos.id, ...order });
  line(`    placed ${pos.id}`);

  const result = broker.close(pos);
  const rec = await call("killjoy_record_close", { id: pos.id, pnl: result.pnl, how: result.how });
  line(`    closed ${pos.id} pnl=${result.pnl.toFixed(2)} | day pnl=${rec.day_pnl} losses in a row=${rec.losses_in_a_row}`);
  if (rec.day_over) { stopped = "day is over (loss limit or profit target hit)"; break; }
}

const status1 = await call("killjoy_status");
line(`stopped: ${stopped}`);
line(`end: locked=${status1.locked} pnl=${status1.pnl} trades=${status1.trades} losses_in_a_row=${status1.losses_in_a_row}`);
await client.close();
