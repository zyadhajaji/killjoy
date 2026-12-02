import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { blankRules, checkTrade, compare, stats, tradingDay, validate } from "../src/engine.js";

const NOW = new Date(2026, 11, 2, 10, 0); // Wed 2 Dec 2026, 10:00 local
const day = tradingDay(NOW);
const R = (o) => ({ ...blankRules(), ...o });
const ev = (type, o, minsAgo = 30) => ({ type, ts: NOW.getTime() - minsAgo * 60000, day, ...o });
const order = (o = {}) => ({ symbol: "EURUSD", side: "buy", lots: 0.5, entry: 1.1, stop_loss: 1.098, take_profit: 1.104, risk: 50, thesis: "London breakout above the Asia high, retest held", ...o });

test("blank rules allow anything", () => {
  assert.equal(checkTrade(R({}), [], order(), NOW).decision, "allowed");
});

test("max daily loss blocks after the loss and before it (open risk counts)", () => {
  const rules = R({ max_daily_loss: 200 });
  const j = [ev("open", { id: "1" }), ev("close", { id: "1", pnl: -160 })];
  const r = checkTrade(rules, j, order({ risk: 50 }), NOW);
  assert.equal(r.decision, "blocked");
  assert.match(r.reasons[0].detail, /down 210/);
  assert.equal(checkTrade(rules, j, order({ risk: 30 }), NOW).decision, "allowed");
});

test("losses in a row, trade count, profit target", () => {
  const j = [ev("open", { id: "1" }), ev("close", { id: "1", pnl: -40 }), ev("open", { id: "2" }), ev("close", { id: "2", pnl: -40 })];
  assert.equal(checkTrade(R({ max_consecutive_losses: 2 }), j, order(), NOW).decision, "blocked");
  assert.equal(checkTrade(R({ max_trades_per_day: 2 }), j, order(), NOW).reasons[0].rule, "max_trades_per_day");
  const win = [ev("open", { id: "3" }), ev("close", { id: "3", pnl: 320 })];
  assert.equal(checkTrade(R({ daily_profit_target: 300 }), win, order(), NOW).reasons[0].rule, "daily_profit_target");
});

test("trade rules: stop loss, wrong-side stop, R:R, symbol, size, thesis", () => {
  const rules = R({ require_stop_loss: true, min_reward_risk: 1.5, allowed_symbols: ["EURUSD"], max_position_lots: 1, require_thesis_chars: 20 });
  assert.equal(checkTrade(rules, [], order(), NOW).decision, "allowed");
  const ids = (o) => checkTrade(rules, [], order(o), NOW).reasons.map((r) => r.rule);
  assert.deepEqual(ids({ stop_loss: undefined }), ["require_stop_loss", "min_reward_risk"]);
  assert.deepEqual(ids({ stop_loss: 1.101 }), ["require_stop_loss"]);
  assert.deepEqual(ids({ take_profit: 1.101 }), ["min_reward_risk"]);
  assert.deepEqual(ids({ symbol: "GBPJPY" }), ["allowed_symbols"]);
  assert.deepEqual(ids({ lots: 3 }), ["max_position_lots"]);
  assert.deepEqual(ids({ thesis: "vibes" }), ["require_thesis_chars"]);
});

test("needs_human above the approval threshold, only when otherwise allowed", () => {
  const rules = R({ human_approval_above_risk: 100 });
  assert.equal(checkTrade(rules, [], order({ risk: 150 }), NOW).decision, "needs_human");
  assert.equal(checkTrade(rules, [], order({ risk: 90 }), NOW).decision, "allowed");
});

test("runaway loop brake, cooldown, averaging down, hours, kill switch, desktop lock", () => {
  const checks = [1, 2, 3].map((i) => ev("check", { allowed: true }, 0.1 * i));
  assert.equal(checkTrade(R({ max_orders_per_minute: 3 }), checks, order(), NOW).reasons[0].rule, "max_orders_per_minute");
  const loss = [ev("open", { id: "1" }, 20), ev("close", { id: "1", pnl: -10 }, 5)];
  assert.match(checkTrade(R({ cooldown_after_loss_min: 15 }), loss, order(), NOW).reasons[0].detail, /10 min left/);
  const pos = [ev("open", { id: "9", symbol: "EURUSD", side: "buy", entry: 1.105 })];
  assert.equal(checkTrade(R({ no_averaging_down: true }), pos, order(), NOW).reasons[0].rule, "no_averaging_down");
  assert.equal(checkTrade(R({ trading_hours: { start: "13:00", end: "17:00" } }), [], order(), NOW).reasons[0].rule, "trading_hours");
  assert.equal(checkTrade(R({}), [ev("kill_switch", { reason: "x" })], order(), NOW).decision, "blocked");
  assert.equal(checkTrade(R({}), [], order(), NOW, { locked: true, reasons: ["day_lock:max_loss"] }).reasons[0].rule, "desktop_lock");
});

test("compare: tighter applies, looser is reported", () => {
  const cur = R({ max_daily_loss: 200, max_trades_per_day: 3, allowed_symbols: ["EURUSD", "XAUUSD"] });
  const { tightened, loosened, merged } = compare(cur, { ...cur, max_daily_loss: 100, max_trades_per_day: 5, allowed_symbols: ["EURUSD"], require_stop_loss: true });
  assert.deepEqual(tightened.sort(), ["allowed_symbols", "max_daily_loss", "require_stop_loss"]);
  assert.deepEqual(loosened, ["max_trades_per_day"]);
  assert.equal(merged.max_trades_per_day, 3);
  assert.equal(merged.max_daily_loss, 100);
});

test("R:R exactly at the minimum passes; one order = one check", () => {
  assert.equal(checkTrade(R({ min_reward_risk: 1.5 }), [], order({ entry: 1.1, stop_loss: 1.098, take_profit: 1.103 }), NOW).decision, "allowed");
  const two = [ev("check", { allowed: true }, 0.2), ev("open", { id: "a" }, 0.2), ev("check", { allowed: true }, 0.1), ev("open", { id: "b" }, 0.1)];
  assert.equal(checkTrade(R({ max_orders_per_minute: 3 }), two, order(), NOW).decision, "allowed");
});

test("validate rejects junk", () => {
  assert.ok(validate({ ...blankRules(), max_daily_loss: -1 }).length);
  assert.ok(validate({ ...blankRules(), bogus: 1 }).length);
  assert.ok(validate({ ...blankRules(), trading_hours: { start: "9", end: "10:00" } }).length);
  assert.equal(validate(blankRules()).length, 0);
});

test("stats split followed vs broken", () => {
  const j = [
    ev("open", { id: "1" }), ev("close", { id: "1", pnl: 60 }),
    ev("open", { id: "2", broke: ["max_risk_per_trade"] }), ev("close", { id: "2", pnl: -150 }),
    ev("check", { allowed: false, rules: ["max_trades_per_day"] }),
  ];
  const s = stats(j, R({}), NOW, 7);
  assert.equal(s.followed_the_plan.pnl, 60);
  assert.equal(s.broke_a_rule.pnl, -150);
  assert.equal(s.cost_of_breaking_rules[0].rule, "max_risk_per_trade");
  assert.equal(s.orders_blocked, 1);
});

test("store: human seals, agent can only tighten, loosening waits 24 h", async () => {
  process.env.KILLJOY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "kj-"));
  const { submitRules, loadStore, rulesInForce } = await import("../src/store.js");
  assert.equal(submitRules({ max_daily_loss: 200 }, "agent", NOW).error, "not_sealed");
  assert.equal(submitRules({ max_daily_loss: 200 }, "human", NOW).result, "sealed");
  assert.equal(submitRules({ max_daily_loss: 100 }, "agent", NOW).result, "applied");
  assert.equal(submitRules({ max_daily_loss: 500 }, "agent", NOW).error, "agents_cannot_loosen");
  const p = submitRules({ max_daily_loss: 500 }, "human", NOW);
  assert.equal(p.result, "pending");
  assert.equal(rulesInForce(loadStore(NOW)).max_daily_loss, 100);
  const later = new Date(NOW.getTime() + 25 * 3600000);
  assert.equal(rulesInForce(loadStore(later)).max_daily_loss, 500);
});
