// KILLJOY rule engine for AI trading agents. Pure functions, no I/O: easy to test, easy to trust.
//
// The model: a human seals a rulebook while calm. An agent asks check_trade() before every
// order and reports what happened with record_*(). Tightening a rule works at once; loosening
// waits for a cooling-off period, so neither a tilted human nor a confused agent can talk the
// rules down mid-session.

export const COOLING_OFF_H = 24;

/** Every rule, off by default (0 / false / empty = off). */
export function blankRules() {
  return {
    // account (per day, reset at day_reset local time)
    max_daily_loss: 0,            // currency amount; realised + open risk counts
    max_trades_per_day: 0,
    max_consecutive_losses: 0,
    daily_profit_target: 0,       // hit it -> done for the day (house money is how green days turn red)
    trading_hours: null,          // { start: "08:00", end: "16:30", days: ["mon",...] } local time
    day_reset: "00:00",
    // per trade
    max_risk_per_trade: 0,        // currency at risk between entry and stop
    require_stop_loss: false,
    min_reward_risk: 0,           // e.g. 1.5
    max_position_lots: 0,
    max_open_positions: 0,
    allowed_symbols: [],          // [] = any
    cooldown_after_loss_min: 0,
    // for agents ("beyond the trading rules")
    require_thesis_chars: 0,      // the agent must write down why, at least this long
    max_orders_per_minute: 0,     // runaway-loop brake
    human_approval_above_risk: 0, // risk above this -> "needs_human" instead of "allowed"
    no_averaging_down: false,     // no adding to a losing position in the same symbol
  };
}

const LABELS = {
  max_daily_loss: "Max daily loss", max_trades_per_day: "Max trades a day", max_consecutive_losses: "Losses in a row",
  daily_profit_target: "Daily profit target", trading_hours: "Trading hours", max_risk_per_trade: "Max risk per trade",
  require_stop_loss: "Stop loss on every trade", min_reward_risk: "Minimum reward:risk", max_position_lots: "Max position size",
  max_open_positions: "Max open positions", allowed_symbols: "Allowed symbols", cooldown_after_loss_min: "Cooldown after a loss",
  require_thesis_chars: "Written thesis before each order", max_orders_per_minute: "Max orders a minute",
  human_approval_above_risk: "Human approval above risk", no_averaging_down: "No averaging down",
};
export const label = (k) => LABELS[k] || k;

// Which direction is "tighter" for each rule. "lower" = a smaller non-zero number is stricter.
const DIR = {
  max_daily_loss: "lower", max_trades_per_day: "lower", max_consecutive_losses: "lower", daily_profit_target: "lower",
  max_risk_per_trade: "lower", max_position_lots: "lower", max_open_positions: "lower", cooldown_after_loss_min: "higher",
  min_reward_risk: "higher", require_thesis_chars: "higher", max_orders_per_minute: "lower", human_approval_above_risk: "lower",
  require_stop_loss: "flag", no_averaging_down: "flag", allowed_symbols: "set", trading_hours: "hours", day_reset: "reset",
};
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function validate(r) {
  const errs = [];
  for (const k of Object.keys(r)) if (!(k in DIR)) errs.push(`unknown rule '${k}'`);
  for (const [k, d] of Object.entries(DIR)) {
    if (d === "lower" || d === "higher") if (!(Number.isFinite(r[k]) && r[k] >= 0)) errs.push(`${k} must be a number >= 0`);
  }
  if (r.trading_hours) {
    const h = r.trading_hours, hm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!hm.test(h.start || "") || !hm.test(h.end || "") || h.start === h.end) errs.push("trading_hours needs start/end as HH:MM, not equal");
    if (h.days && !h.days.every((d) => DAYS.includes(d))) errs.push("trading_hours.days: use mon..sun");
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.day_reset)) errs.push("day_reset must be HH:MM");
  if (!Array.isArray(r.allowed_symbols)) errs.push("allowed_symbols must be a list");
  return errs;
}

export function activeRules(r) {
  return Object.keys(DIR).filter((k) => k !== "day_reset" && isOn(r, k));
}
function isOn(r, k) {
  const v = r[k];
  if (DIR[k] === "flag") return !!v;
  if (DIR[k] === "set") return Array.isArray(v) && v.length > 0;
  if (DIR[k] === "hours") return !!v;
  return Number(v) > 0;
}

/** Compare a proposed rulebook to the sealed one, rule by rule. */
export function compare(cur, next) {
  const tightened = [], loosened = [];
  const merged = { ...cur };
  for (const k of Object.keys(DIR)) {
    const a = cur[k], b = next[k];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    let tighter;
    switch (DIR[k]) {
      case "lower": tighter = (b > 0 && (a === 0 || b < a)); break;
      case "higher": tighter = b > a; break;
      case "flag": tighter = !!b && !a; break;
      case "set": tighter = b.length > 0 && (a.length === 0 || b.every((s) => a.includes(s))); break;
      case "hours": tighter = !!b && (!a || (b.start >= a.start && b.end <= a.end && (b.days || DAYS).every((d) => (a.days || DAYS).includes(d)))); break;
      case "reset": tighter = false; break;
    }
    if (tighter) { tightened.push(k); merged[k] = b; } else loosened.push(k);
  }
  return { tightened, loosened, merged };
}

/* ---------------- time ---------------- */
const hm = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
/** "YYYY-MM-DD" of the trading day `now` belongs to (local time, day starts at day_reset). */
export function tradingDay(now, dayReset = "00:00") {
  const d = new Date(now.getTime() - hm(dayReset) * 60000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function nextReset(now, dayReset = "00:00") {
  const d = new Date(now); d.setHours(0, hm(dayReset), 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
}
function inHours(h, now) {
  if (!h) return true;
  const days = h.days && h.days.length ? h.days : DAYS;
  if (!days.includes(DAYS[now.getDay()])) return false;
  const m = now.getHours() * 60 + now.getMinutes(), s = hm(h.start), e = hm(h.end);
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/* ---------------- day state from the journal ---------------- */
/** Today's numbers from the journal entries (opened/closed/blocked). */
export function dayState(journal, rules, now) {
  const today = tradingDay(now, rules.day_reset);
  const t = journal.filter((e) => e.day === today);
  const closed = t.filter((e) => e.type === "close");
  const opened = t.filter((e) => e.type === "open");
  const openIds = new Set(opened.map((e) => e.id));
  for (const c of closed) openIds.delete(c.id);
  const open = opened.filter((e) => openIds.has(e.id));
  const realised = closed.reduce((a, e) => a + (e.pnl || 0), 0);
  let streak = 0;
  for (let i = closed.length - 1; i >= 0 && closed[i].pnl < 0; i--) streak++;
  const lastLoss = [...closed].reverse().find((e) => e.pnl < 0);
  const minuteAgo = now.getTime() - 60000;
  // Every order attempt is one check, allowed or not (a fill is the same order, not a second one).
  // Blocked attempts count too: an agent retrying a refused order is exactly the loop to brake.
  const recentOrders = t.filter((e) => e.type === "check" && e.ts >= minuteAgo).length;
  const kill = t.find((e) => e.type === "kill_switch");
  return { day: today, realised, trades: opened.length, open, streak, lastLoss, recentOrders, kill, openRisk: open.reduce((a, e) => a + (e.risk || 0), 0) };
}

/* ---------------- the check ---------------- */
/**
 * May the agent place this order? Returns { decision: "allowed" | "blocked" | "needs_human",
 * reasons: [{rule, label, detail}], warnings, remaining }.
 * `order`: { symbol, side: "buy"|"sell", lots, entry, stop_loss, take_profit, risk, thesis }
 * `external`: lock state from the KILLJOY desktop agent, if running ({ locked, reasons }).
 */
export function checkTrade(rules, journal, order, now = new Date(), external = null) {
  const s = dayState(journal, rules, now);
  const reasons = [], warnings = [];
  const no = (rule, detail) => reasons.push({ rule, label: label(rule), detail });

  if (external && external.locked) no("desktop_lock", `Your KILLJOY desktop lock is on (${(external.reasons || []).join(", ") || "locked"}). Agents stop too.`);
  if (s.kill) no("kill_switch", "Kill switch pulled today. Back after the reset.");

  // account
  if (rules.max_daily_loss > 0 && -s.realised >= rules.max_daily_loss) no("max_daily_loss", `Down ${fmt(-s.realised)} of ${fmt(rules.max_daily_loss)} today.`);
  if (rules.daily_profit_target > 0 && s.realised >= rules.daily_profit_target) no("daily_profit_target", `Up ${fmt(s.realised)}. Target ${fmt(rules.daily_profit_target)} hit. Day done, keep it.`);
  if (rules.max_trades_per_day > 0 && s.trades >= rules.max_trades_per_day) no("max_trades_per_day", `${s.trades} of ${rules.max_trades_per_day} trades used.`);
  if (rules.max_consecutive_losses > 0 && s.streak >= rules.max_consecutive_losses) no("max_consecutive_losses", `${s.streak} losses in a row. This is where revenge trading starts.`);
  if (rules.trading_hours && !inHours(rules.trading_hours, now)) no("trading_hours", `Outside ${rules.trading_hours.start}-${rules.trading_hours.end}.`);
  if (rules.cooldown_after_loss_min > 0 && s.lastLoss) {
    const left = s.lastLoss.ts + rules.cooldown_after_loss_min * 60000 - now.getTime();
    if (left > 0) no("cooldown_after_loss_min", `Cooldown after a loss: ${Math.ceil(left / 60000)} min left.`);
  }
  if (rules.max_open_positions > 0 && s.open.length >= rules.max_open_positions) no("max_open_positions", `${s.open.length} positions already open.`);
  if (rules.max_orders_per_minute > 0 && s.recentOrders >= rules.max_orders_per_minute) no("max_orders_per_minute", `${s.recentOrders} orders in the last minute. Possible loop: slow down.`);

  // trade
  const sym = String(order.symbol || "").toUpperCase();
  if (rules.allowed_symbols.length && !rules.allowed_symbols.map((x) => x.toUpperCase()).includes(sym)) no("allowed_symbols", `${sym || "(no symbol)"} is not on the list: ${rules.allowed_symbols.join(", ")}.`);
  const hasSL = Number.isFinite(order.stop_loss) && order.stop_loss > 0;
  if (rules.require_stop_loss && !hasSL) no("require_stop_loss", "No stop loss on the order.");
  if (hasSL && Number.isFinite(order.entry) && order.side) {
    const wrongSide = order.side === "buy" ? order.stop_loss >= order.entry : order.stop_loss <= order.entry;
    if (wrongSide) no("require_stop_loss", "Stop loss is on the wrong side of the entry.");
  }
  const risk = Number(order.risk) || 0;
  if (rules.max_risk_per_trade > 0) {
    if (!risk) no("max_risk_per_trade", "Say how much this order risks (entry to stop, in account currency).");
    else if (risk > rules.max_risk_per_trade) no("max_risk_per_trade", `Risks ${fmt(risk)}, the limit is ${fmt(rules.max_risk_per_trade)}.`);
  }
  if (rules.max_daily_loss > 0 && risk > 0 && -s.realised + s.openRisk + risk > rules.max_daily_loss) {
    no("max_daily_loss", `If this and the open trades hit their stops you'd be down ${fmt(-s.realised + s.openRisk + risk)}, over ${fmt(rules.max_daily_loss)}.`);
  }
  if (rules.max_position_lots > 0 && Number(order.lots) > rules.max_position_lots) no("max_position_lots", `${order.lots} lots, the limit is ${rules.max_position_lots}.`);
  if (rules.min_reward_risk > 0) {
    const rr = rewardRisk(order);
    if (rr == null) no("min_reward_risk", "Needs entry, stop loss and take profit to check reward:risk.");
    else if (rr < rules.min_reward_risk - 1e-9) no("min_reward_risk", `Reward:risk ${rr.toFixed(2)}, the minimum is ${rules.min_reward_risk}.`);
  }
  if (rules.no_averaging_down) {
    const loser = s.open.find((p) => p.symbol === sym && p.side === order.side && Number.isFinite(p.entry) && Number.isFinite(order.entry) &&
      (order.side === "buy" ? order.entry < p.entry : order.entry > p.entry));
    if (loser) no("no_averaging_down", `Adding to a losing ${sym} ${order.side} (in at ${loser.entry}).`);
  }
  if (rules.require_thesis_chars > 0 && String(order.thesis || "").trim().length < rules.require_thesis_chars) {
    no("require_thesis_chars", `Write why first: at least ${rules.require_thesis_chars} characters of thesis.`);
  }

  // warnings: close to a limit
  if (rules.max_daily_loss > 0 && -s.realised >= rules.max_daily_loss * 0.7 && -s.realised < rules.max_daily_loss) warnings.push(`${Math.round((-s.realised / rules.max_daily_loss) * 100)}% of the daily loss used.`);
  if (rules.max_trades_per_day > 0 && s.trades === rules.max_trades_per_day - 1) warnings.push("Last trade of the day.");

  let decision = reasons.length ? "blocked" : "allowed";
  if (decision === "allowed" && rules.human_approval_above_risk > 0 && risk > rules.human_approval_above_risk) {
    decision = "needs_human";
    reasons.push({ rule: "human_approval_above_risk", label: label("human_approval_above_risk"), detail: `Risk ${fmt(risk)} is above ${fmt(rules.human_approval_above_risk)}. Ask the human first.` });
  }
  return {
    decision, reasons, warnings,
    remaining: {
      loss_budget: rules.max_daily_loss > 0 ? round(rules.max_daily_loss + s.realised - s.openRisk) : null,
      trades: rules.max_trades_per_day > 0 ? Math.max(0, rules.max_trades_per_day - s.trades) : null,
    },
    day: s.day,
  };
}

export function rewardRisk(o) {
  if (![o.entry, o.stop_loss, o.take_profit].every((x) => Number.isFinite(x) && x > 0)) return null;
  const risk = Math.abs(o.entry - o.stop_loss), reward = Math.abs(o.take_profit - o.entry);
  return risk ? reward / risk : null;
}

/* ---------------- journal stats ---------------- */
/** Discipline stats over the last `days` trading days. */
export function stats(journal, rules, now = new Date(), days = 30) {
  const from = tradingDay(new Date(now.getTime() - (days - 1) * 86400000), rules.day_reset);
  const j = journal.filter((e) => e.day >= from);
  const opens = new Map(j.filter((e) => e.type === "open").map((e) => [e.id, e]));
  const closes = j.filter((e) => e.type === "close");
  const trades = closes.map((c) => ({ ...opens.get(c.id), ...c, broke: (c.broke || []).concat((opens.get(c.id) || {}).broke || []) }));
  const ok = trades.filter((t) => !t.broke.length), bad = trades.filter((t) => t.broke.length);
  const blocked = j.filter((e) => e.type === "check" && (e.decision ? e.decision === "blocked" : e.allowed === false));
  const bucket = (v) => ({ trades: v.length, pnl: round(v.reduce((a, t) => a + (t.pnl || 0), 0)), win_pct: v.length ? round((v.filter((t) => t.pnl > 0).length / v.length) * 100) : null });
  const byRule = {};
  for (const t of bad) for (const r of t.broke) { byRule[r] ??= { rule: r, label: label(r), trades: 0, pnl: 0 }; byRule[r].trades++; byRule[r].pnl = round(byRule[r].pnl + (t.pnl || 0)); }
  const blockedBy = {};
  for (const b of blocked) for (const r of b.rules || []) blockedBy[r] = (blockedBy[r] || 0) + 1;
  const dayKeys = [...new Set(j.map((e) => e.day))].sort();
  const cleanDays = dayKeys.filter((d) => !trades.some((t) => t.day === d && t.broke.length)).length;
  const score = trades.length ? Math.round(((ok.length / trades.length) * 0.6 + (cleanDays / Math.max(1, dayKeys.length)) * 0.4) * 100) : 100;
  return {
    since: from, discipline_score: score,
    followed_the_plan: bucket(ok), broke_a_rule: bucket(bad),
    cost_of_breaking_rules: Object.values(byRule).sort((a, b) => a.pnl - b.pnl),
    orders_blocked: blocked.length, blocked_by_rule: blockedBy,
    days_traded: dayKeys.length, clean_days: cleanDays,
  };
}

const round = (n) => Math.round(n * 100) / 100;
const fmt = (n) => (n < 0 ? "-" : "") + Math.abs(round(n)).toLocaleString("en-US");
