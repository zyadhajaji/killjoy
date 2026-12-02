// Development server for the KILLJOY app window. Node 18+, no dependencies.
//
//   node dev-server.mjs                 serve ui/ on :5190, proxy /api/* to the agent on 127.0.0.1:47600
//   node dev-server.mjs --mock          serve ui/ with a fake agent in memory (no Rust needed)
//   node dev-server.mjs --mock=locked   fake agent that starts with a max-loss day lock
//   KJ_TOKEN=... KJ_AGENT=127.0.0.1:47600 PORT=5190
//
// The proxy adds the bridge token to POST bodies, the same job src-tauri/src/main.rs does
// in the real app, so the page itself never holds it.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "ui");
const PORT = Number(process.env.PORT || 5190);
const AGENT = process.env.KJ_AGENT || "127.0.0.1:47600";
const TOKEN = process.env.KJ_TOKEN || "change-me";
const MOCK = process.argv.find((a) => a.startsWith("--mock"));
const MOCK_MODE = MOCK && MOCK.includes("=") ? MOCK.split("=")[1] : "";
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

/* ---------------- fake agent ---------------- */
const now = () => Math.floor(Date.now() / 1000);
const nextMidnight = () => { const d = new Date(); d.setHours(24, 0, 0, 0); return Math.floor(d / 1000); };
const mock = {
  rb: { sealed: null, draft: null, pending: null },
  hold: MOCK_MODE === "locked" ? { reason: "max_loss 212.40/200 (mt5:5123)", until: nextMidnight() } : null,
  acct: { source: "mt5", account: "5123", server: "ICMarketsSC-Demo", currency: "USD", trades_opened: MOCK_MODE === "locked" ? 3 : 2, trades_closed: 2,
    realized_pnl: MOCK_MODE === "locked" ? -212.4 : -84.2, floating_pnl: MOCK_MODE === "locked" ? 0 : 31.5, open_positions: MOCK_MODE === "locked" ? 0 : 1, balance: 10234.5, equity: 10265.9,
    day_start_balance: 10318.7, consecutive_losses: MOCK_MODE === "locked" ? 2 : 1, week_realized_pnl: 140.2, algo_enabled: true, ts: now() },
};
if (MOCK_MODE === "locked" || MOCK_MODE === "sealed") {
  mock.rb.sealed = { hash: "9f3a21c4", sealed_unix: now() - 86400 * 3, rulebook: { version: 1, name: "KILLJOY Free",
    account: { max_daily_loss: { amount: 200, pct: 0 }, max_trades_per_day: 3, max_consecutive_losses: 2, weekly_loss: { amount: 0, pct: 0 }, daily_profit_target: { amount: 0, pct: 0 }, windows: [], day_reset: "00:00", week_start: "mon", flat_time: "" },
    trade: { sl_required: { enabled: false } }, ritual: { checklist: [] }, escalation: { steps: ["warn", "cooldown", "day_lock"], cooldown_min: 15 }, custom: [] } };
}
if (MOCK_MODE === "draft") {
  mock.rb.draft = { hash: "", sealed_unix: 0, rulebook: { version: 1, name: "KILLJOY Free",
    account: { max_daily_loss: { amount: 200, pct: 0 }, max_trades_per_day: 3, max_consecutive_losses: 0, weekly_loss: { amount: 0, pct: 0 }, daily_profit_target: { amount: 0, pct: 0 }, windows: [{ name: "MY HOURS", tz: "Europe/London", days: ["mon", "tue", "wed", "thu", "fri"], start: "08:00", end: "11:30" }], day_reset: "00:00", week_start: "mon", flat_time: "" },
    trade: { sl_required: { enabled: false } }, ritual: { checklist: [] }, escalation: { steps: ["warn", "cooldown", "day_lock"], cooldown_min: 15 }, custom: [] } };
}
function activeRules(rb) {
  const a = rb.account || {}, t = rb.trade || {}, on = (l) => l && (l.amount > 0 || l.pct > 0);
  return [on(a.max_daily_loss), a.max_trades_per_day > 0, a.max_consecutive_losses > 0, on(a.weekly_loss), on(a.daily_profit_target), (a.windows || []).length > 0, !!a.flat_time, t.sl_required && t.sl_required.enabled].filter(Boolean).length;
}
function mockRoute(method, p, body) {
  const reasons = [];
  if (!mock.rb.sealed) reasons.push("no_rulebook");
  if (mock.hold) reasons.push("day_lock:" + mock.hold.reason);
  mock.acct.received_unix = now();
  switch (method + " " + p) {
    case "GET /v1/state": return [200, { locked: reasons.length > 0, reasons, close_positions: false, day_reset_min: 0, hold_until: mock.hold ? mock.hold.until : 0, cooldown_until: 0, since: now() - 600, ts: now() }];
    case "GET /v1/accounts": return [200, MOCK_MODE === "empty" ? [] : [mock.acct]];
    case "GET /v1/edition": return [200, { edition: "free", max_rules: 3, history_days: 7, device: false }];
    case "GET /v1/rulebook": return [200, mock.rb];
    case "GET /v1/stats": return [200, { discipline_score: 71, clean_day_streak: 2, trades: { total: 14, compliant: 11, compliant_pct: 78.6 }, days: { total: 5, clean: 3, clean_pct: 60 },
      cost_of_breaking: { compliant: { trades: 11, pnl: 412.6, avg_pnl: 37.5, win_pct: 54.5 }, breaking: { trades: 3, pnl: -388.1, avg_pnl: -129.4, win_pct: 0 }, breaking_total_pnl: -388.1, avg_pnl_gap: 166.9 },
      by_rule: [{ rule: "max_trades", violations: 1, trades: 1, pnl: -96.2 }, { rule: "sl_required", violations: 2, trades: 2, pnl: -291.9 }],
      today: { day: new Date().toISOString().slice(0, 10), trades: 2, compliant: 2, pnl: -84.2, violations: [] }, history_from: "", edition: { edition: "free" } }];
    case "POST /v1/rulebook": {
      const rb = body.rulebook;
      if (activeRules(rb) > 3) return [402, { error: "free_limit", max_rules: 3, rules: activeRules(rb) }];
      const hash = Math.random().toString(16).slice(2, 10);
      if (!mock.rb.sealed) { mock.rb.sealed = { rulebook: rb, hash, sealed_unix: now() }; return [200, { result: "needs_seal", hash, rules: activeRules(rb) }]; }
      mock.rb.sealed = { rulebook: rb, hash, sealed_unix: mock.rb.sealed.sealed_unix };
      return [200, { result: "applied", hash, tightened: [] }];
    }
    case "POST /v1/rulebook/cancel": mock.rb.pending = null; return [200, { cancelled: true }];
  }
  return [404, { error: "not_found" }];
}

/* ---------------- server ---------------- */
function readBody(req) { return new Promise((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res(b)); }); }

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/_token") { res.end(TOKEN); return; }
  if (url.pathname.startsWith("/api/")) {
    const p = url.pathname.slice(4);
    let raw = req.method === "POST" ? await readBody(req) : "";
    if (MOCK) {
      const [code, body] = mockRoute(req.method, p, raw ? JSON.parse(raw) : {});
      res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); return;
    }
    if (req.method === "POST") { const j = raw ? JSON.parse(raw) : {}; j.token = TOKEN; raw = JSON.stringify(j); }
    const [host, port] = AGENT.split(":");
    const up = http.request({ host, port, path: p + url.search, method: req.method, headers: { "Content-Type": "application/json", "X-Killjoy-Token": TOKEN } }, (r) => {
      res.writeHead(r.statusCode, { "Content-Type": r.headers["content-type"] || "application/json" }); r.pipe(res);
    });
    up.on("error", () => { res.writeHead(502); res.end('{"error":"agent_unreachable"}'); });
    up.end(raw);
    return;
  }
  let f = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)));
  if (!f.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  fs.readFile(f, (e, data) => {
    if (e) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-store" }); res.end(data);
  });
}).listen(PORT, "127.0.0.1", () => console.log(`KILLJOY app UI on http://127.0.0.1:${PORT}  (${MOCK ? "mock agent " + (MOCK_MODE || "fresh") : "agent " + AGENT})`));
