//! The tracker: every trade with its rule check, every violation, and the numbers computed
//! from them (discipline score, clean-day streak, cost of breaking the rules).
//!
//! Storage is two append-only files next to the state file:
//!   trades.jsonl      one closed trade per line, with the rule ids it broke (empty = compliant)
//!   violations.jsonl  one violation per line: trade-rule violations reported by a bridge
//!                     ("trade") and account-rule breaches seen by the agent ("account")
//!
//! Everything here describes the user's own past trades. It is never a prediction and the UI
//! must not present it as one.

use crate::state::{append_jsonl, AccountStats};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const TRADES_FILE: &str = "trades.jsonl";
pub const VIOLATIONS_FILE: &str = "violations.jsonl";
pub const HONOUR_FILE: &str = "honour.jsonl";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TradeRec {
    pub ts: i64,
    /// Trading day (agent's day boundary), "2026-11-30".
    pub day: String,
    pub account: String,
    pub id: u64,
    pub symbol: String,
    pub lots: f64,
    pub pnl: f64,
    /// Rule ids this trade broke. Empty = a CLEAN trade, whatever its P&L.
    pub rules: Vec<String>,
    /// Money at risk at entry (from the first stop loss seen). 0 = unknown, no R multiple.
    pub risk: f64,
    /// Setup tag (the order comment on MT5). "" = untagged.
    pub tag: String,
    /// "buy" | "sell", prices, and how many rules were switched on when it closed (export).
    pub side: String,
    pub entry: f64,
    pub exit: f64,
    pub sl: f64,
    pub tp: f64,
    pub checked: u32,
}

/// An honour rule answered at the device: confirmed or skipped. Never "enforced".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct HonourRec {
    pub ts: i64,
    pub day: String,
    /// The rule text as sealed.
    pub text: String,
    /// "session" (checklist) or "trade" (per-trade confirm).
    pub when: String,
    pub confirmed: bool,
}

impl TradeRec {
    pub fn clean(&self) -> bool {
        self.rules.is_empty()
    }

    /// R multiple: result in units of the risk taken. None when the risk is unknown.
    pub fn r(&self) -> Option<f64> {
        (self.risk > 0.0).then(|| self.pnl / self.risk)
    }
}

/// Clean-trade counts worth a gold sweep on the device.
pub const TRADE_MILESTONES: [usize; 6] = [10, 50, 100, 250, 500, 1000];
pub const STREAK_MILESTONES: [u32; 6] = [5, 10, 20, 30, 50, 100];
/// A week / month only counts as "clean" with at least this many trading days in it.
const MIN_DAYS_CLEAN_WEEK: usize = 3;
const MIN_DAYS_CLEAN_MONTH: usize = 8;

fn avg_r(trades: &[&TradeRec]) -> Option<f64> {
    let rs: Vec<f64> = trades.iter().filter_map(|t| t.r()).collect();
    if rs.is_empty() {
        None
    } else {
        Some(round2(rs.iter().sum::<f64>() / rs.len() as f64))
    }
}

/// "2026-11-30" -> ("2026-W49", "2026-11"). Unparsable days group under themselves.
pub fn periods(day: &str) -> (String, String) {
    use chrono::Datelike;
    match chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d") {
        Ok(d) => {
            let w = d.iso_week();
            (format!("{}-W{:02}", w.year(), w.week()), format!("{}-{:02}", d.year(), d.month()))
        }
        Err(_) => (day.to_string(), day.to_string()),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ViolRec {
    pub ts: i64,
    pub day: String,
    pub account: String,
    pub seq: u64,
    /// Rule id: symbol | risk | lots | no_sl | rr | max_pos | add_loser | cooldown | news
    /// (trade rules) or max_loss | max_trades | loss_streak | weekly_loss | profit_target.
    pub rule: String,
    pub ticket: u64,
    pub symbol: String,
    /// What the bridge did: closed | cancelled | reduced | logged.
    pub action: String,
    /// "trade" or "account".
    pub kind: String,
}

fn read_jsonl<T: for<'de> Deserialize<'de>>(path: &Path) -> Vec<T> {
    crate::vault::read_lines(path).iter().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

fn pct(part: usize, whole: usize) -> f64 {
    if whole == 0 {
        100.0
    } else {
        (part as f64 / whole as f64 * 1000.0).round() / 10.0
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn bucket(trades: &[&TradeRec]) -> serde_json::Value {
    let n = trades.len();
    let pnl: f64 = trades.iter().map(|t| t.pnl).sum();
    let wins = trades.iter().filter(|t| t.pnl > 0.0).count();
    serde_json::json!({
        "trades": n,
        "pnl": round2(pnl),
        "avg_pnl": if n == 0 { 0.0 } else { round2(pnl / n as f64) },
        "win_pct": if n == 0 { 0.0 } else { pct(wins, n) },
    })
}

pub struct Tracker {
    dir: PathBuf,
    pub trades: Vec<TradeRec>,
    pub viols: Vec<ViolRec>,
    seen_trades: HashSet<(String, u64)>,
    last_seq: HashMap<String, u64>,
    /// Account breaches already logged today, so a breach that stays true is logged once.
    logged_breaches: HashSet<(String, String)>,
    /// Positive events waiting to go to the device and the event log (agent.rs drains this):
    /// {"t":"good","e":"clean_trade"|"plan_followed"|"clean_day"|"milestone", ...}
    pub good: Vec<serde_json::Value>,
    /// Honour-rule answers (confirmed / skipped).
    pub honour: Vec<HonourRec>,
    /// Compact trade records not yet mirrored to the device's encrypted log (agent.rs drains).
    pub mirror: Vec<String>,
}

impl Tracker {
    pub fn load(dir: &Path) -> Tracker {
        let trades: Vec<TradeRec> = read_jsonl(&dir.join(TRADES_FILE));
        let viols: Vec<ViolRec> = read_jsonl(&dir.join(VIOLATIONS_FILE));
        let seen_trades = trades.iter().map(|t| (t.account.clone(), t.id)).collect();
        let mut last_seq: HashMap<String, u64> = HashMap::new();
        let mut logged_breaches = HashSet::new();
        for v in &viols {
            if v.kind == "trade" {
                let e = last_seq.entry(v.account.clone()).or_insert(0);
                *e = (*e).max(v.seq);
            } else {
                logged_breaches.insert((v.day.clone(), v.rule.clone()));
            }
        }
        let honour: Vec<HonourRec> = read_jsonl(&dir.join(HONOUR_FILE));
        Tracker {
            dir: dir.to_path_buf(),
            trades,
            viols,
            seen_trades,
            last_seq,
            logged_breaches,
            good: Vec::new(),
            honour,
            mirror: Vec::new(),
        }
    }

    fn push_viol(&mut self, v: ViolRec) {
        if let Ok(value) = serde_json::to_value(&v) {
            append_jsonl(&self.dir.join(VIOLATIONS_FILE), &value);
        }
        self.viols.push(v);
    }

    /// Take the violations and closed trades out of a bridge report. Returns the trade-rule
    /// violations that are new (for the escalation ladder). Bridges repeat their recent
    /// violations and trades in every report; `seq` and the position id make this idempotent.
    pub fn ingest(&mut self, st: &AccountStats, day: &str, now_unix: i64) -> Vec<ViolRec> {
        self.ingest_checked(st, day, now_unix, 0)
    }

    /// As `ingest`, also recording how many rules were switched on (for the export).
    pub fn ingest_checked(&mut self, st: &AccountStats, day: &str, now_unix: i64, rules_on: u32) -> Vec<ViolRec> {
        let account = st.key();
        let mut fresh = Vec::new();

        let last = self.last_seq.get(&account).copied().unwrap_or(0);
        let mut reported: Vec<_> = st.viol.iter().filter(|v| v.seq > last && !v.rule.is_empty()).collect();
        reported.sort_by_key(|v| v.seq);
        for v in reported {
            let rec = ViolRec {
                ts: if v.ts > 0 { v.ts } else { now_unix },
                day: day.to_string(),
                account: account.clone(),
                seq: v.seq,
                rule: v.rule.clone(),
                ticket: v.ticket,
                symbol: v.symbol.clone(),
                action: v.action.clone(),
                kind: "trade".to_string(),
            };
            self.last_seq.insert(account.clone(), v.seq);
            self.push_viol(rec.clone());
            fresh.push(rec);
        }

        for c in &st.closed {
            if c.id == 0 || !self.seen_trades.insert((account.clone(), c.id)) {
                continue;
            }
            let mut rules: Vec<String> = self
                .viols
                .iter()
                .filter(|v| v.kind == "trade" && v.account == account && v.ticket == c.id)
                .map(|v| v.rule.clone())
                .collect();
            rules.sort();
            rules.dedup();
            let rec = TradeRec {
                ts: if c.t > 0 { c.t } else { now_unix },
                day: day.to_string(),
                account: account.clone(),
                id: c.id,
                symbol: c.sym.clone(),
                lots: c.lots,
                pnl: c.pnl,
                rules,
                risk: c.risk,
                tag: c.tag.trim().to_lowercase(),
                side: c.side.clone(),
                entry: c.entry,
                exit: c.exit,
                sl: c.sl,
                tp: c.tp,
                checked: rules_on,
            };
            // Mirror for the device's encrypted copy: "T|ts|symbol|side|lots|pnl|r|rules|tag".
            self.mirror.push(format!(
                "T|{}|{}|{}|{:.2}|{:.2}|{:.2}|{}|{}",
                rec.ts,
                rec.symbol,
                rec.side.chars().next().unwrap_or('?'),
                rec.lots,
                rec.pnl,
                rec.r().unwrap_or(0.0),
                rec.rules.join("+"),
                rec.tag.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect::<String>(),
            ));
            if let Ok(value) = serde_json::to_value(&rec) {
                append_jsonl(&self.dir.join(TRADES_FILE), &value);
            }
            // Reward the process, not the P&L: a losing trade that followed every rule is
            // celebrated; a winning trade that broke one never is.
            if rec.clean() {
                let n = self.trades.iter().filter(|t| t.clean()).count() + 1;
                let r = rec.r().map(round2).unwrap_or(0.0);
                self.good.push(serde_json::json!({"t": "good", "e": "clean_trade", "r": r, "n": n}));
                if TRADE_MILESTONES.contains(&n) {
                    self.good.push(serde_json::json!({"t": "good", "e": "milestone", "k": "trades", "v": n}));
                }
            }
            self.trades.push(rec);
        }
        fresh
    }

    /// The trading day `day` is over (`today` has started). Emits clean_day and any streak /
    /// first-clean-week / first-clean-month milestone it completed.
    pub fn close_day(&mut self, day: &str, today: &str) {
        let days: Vec<(String, bool)> = self.day_map().iter().map(|(d, c)| (d.to_string(), *c)).collect();
        if !days.iter().any(|(d, clean)| d == day && *clean) {
            return; // no trades that day, or a violation: nothing to celebrate
        }
        let streak = self.clean_streak();
        let best = self.longest_streak();
        self.good.push(serde_json::json!({"t": "good", "e": "clean_day", "streak": streak, "best": best}));
        if STREAK_MILESTONES.contains(&streak) {
            self.good.push(serde_json::json!({"t": "good", "e": "milestone", "k": "streak", "v": streak}));
        }
        // A week or month can only be judged once a day outside it exists.
        let (week, month) = periods(day);
        let (week_now, month_now) = periods(today);
        let clean_periods = |pick: fn(&str) -> String, min_days: usize| -> Vec<String> {
            let mut by: BTreeMap<String, (usize, bool)> = BTreeMap::new();
            for (d, clean) in &days {
                let e = by.entry(pick(d)).or_insert((0, true));
                e.0 += 1;
                e.1 &= *clean;
            }
            by.into_iter().filter(|(_, (n, clean))| *clean && *n >= min_days).map(|(k, _)| k).collect()
        };
        if week != week_now {
            let weeks = clean_periods(|d| periods(d).0, MIN_DAYS_CLEAN_WEEK);
            if weeks.len() == 1 && weeks[0] == week {
                self.good.push(serde_json::json!({"t": "good", "e": "milestone", "k": "week", "v": 1}));
            }
        }
        if month != month_now {
            let months = clean_periods(|d| periods(d).1, MIN_DAYS_CLEAN_MONTH);
            if months.len() == 1 && months[0] == month {
                self.good.push(serde_json::json!({"t": "good", "e": "milestone", "k": "month", "v": 1}));
            }
        }
    }

    /// An honour rule was confirmed or skipped at the device.
    pub fn record_honour(&mut self, text: &str, when: &str, confirmed: bool, day: &str, now_unix: i64) {
        let rec = HonourRec { ts: now_unix, day: day.to_string(), text: text.to_string(), when: when.to_string(), confirmed };
        if let Ok(value) = serde_json::to_value(&rec) {
            append_jsonl(&self.dir.join(HONOUR_FILE), &value);
        }
        self.honour.push(rec);
    }

    /// Per honour rule: how often it was confirmed and how often skipped.
    fn honour_json(&self) -> Vec<serde_json::Value> {
        let mut by: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
        for h in &self.honour {
            let e = by.entry(h.text.as_str()).or_default();
            if h.confirmed {
                e.0 += 1;
            } else {
                e.1 += 1;
            }
        }
        by.iter()
            .map(|(text, (yes, no))| serde_json::json!({"text": text, "confirmed": yes, "skipped": no, "enforced": false}))
            .collect()
    }

    /// Longest run of clean trading days ever (personal best).
    pub fn longest_streak(&self) -> u32 {
        let (mut best, mut run) = (0u32, 0u32);
        for clean in self.day_map().values() {
            run = if *clean { run + 1 } else { 0 };
            best = best.max(run);
        }
        best
    }

    /// Positive side of the tracker, for GET /v1/stats.
    fn good_json(&self) -> serde_json::Value {
        let clean: Vec<&TradeRec> = self.trades.iter().filter(|t| t.clean()).collect();
        let broken: Vec<&TradeRec> = self.trades.iter().filter(|t| !t.clean()).collect();
        let clean_pnl: f64 = clean.iter().map(|t| t.pnl).sum();

        // Best setup by tag: clean trades only, at least 3 of them, ranked by average R
        // (by average P&L when no R is known).
        let mut tags: BTreeMap<&str, Vec<&TradeRec>> = BTreeMap::new();
        for t in clean.iter().filter(|t| !t.tag.is_empty()) {
            tags.entry(t.tag.as_str()).or_default().push(*t);
        }
        let rank = |v: &Vec<&TradeRec>| avg_r(v).unwrap_or_else(|| v.iter().map(|t| t.pnl).sum::<f64>() / v.len() as f64);
        let best_tag = tags
            .iter()
            .filter(|(_, v)| v.len() >= 3)
            .max_by(|a, b| rank(a.1).partial_cmp(&rank(b.1)).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(tag, v)| {
                serde_json::json!({"tag": tag, "trades": v.len(), "avg_r": avg_r(v), "pnl": round2(v.iter().map(|t| t.pnl).sum::<f64>())})
            });

        // Best discipline week: highest share of clean trades, at least 5 trades in the week.
        let mut weeks: BTreeMap<String, (usize, usize)> = BTreeMap::new();
        for t in &self.trades {
            let e = weeks.entry(periods(&t.day).0).or_insert((0, 0));
            e.0 += 1;
            e.1 += usize::from(t.clean());
        }
        let best_week = weeks
            .iter()
            .filter(|(_, (n, _))| *n >= 5)
            .max_by(|a, b| pct(a.1 .1, a.1 .0).partial_cmp(&pct(b.1 .1, b.1 .0)).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(w, (n, ok))| serde_json::json!({"week": w, "trades": n, "clean_pct": pct(*ok, *n)}));

        let reached: Vec<usize> = TRADE_MILESTONES.iter().copied().filter(|m| clean.len() >= *m).collect();
        let next = TRADE_MILESTONES.iter().copied().find(|m| clean.len() < *m);
        serde_json::json!({
            "clean_trades": clean.len(),
            "broken_trades": broken.len(),
            "avg_r_clean": avg_r(&clean),
            "avg_r_broken": avg_r(&broken),
            "best_setup": best_tag,
            // Only present when true. The user's own past result, never a promise.
            "made_money_following_plan": if clean_pnl > 0.0 { Some(round2(clean_pnl)) } else { None },
            "personal_bests": { "longest_clean_streak": self.longest_streak(), "best_week": best_week },
            "milestones_reached": reached,
            "next_milestone": next,
        })
    }

    /// An account rule locked the day (max_loss, max_trades, ...). Logged once per day and rule.
    /// Stopping because the plan said stop is a good thing: the device shows "PLAN FOLLOWED".
    pub fn record_account_breach(&mut self, rule: &str, day: &str, now_unix: i64) {
        if !self.logged_breaches.insert((day.to_string(), rule.to_string())) {
            return;
        }
        self.good.push(serde_json::json!({"t": "good", "e": "plan_followed", "rule": rule}));
        self.push_viol(ViolRec {
            ts: now_unix,
            day: day.to_string(),
            rule: rule.to_string(),
            action: "locked".to_string(),
            kind: "account".to_string(),
            ..Default::default()
        });
    }

    /// Trade-rule violations on this trading day: the input to the escalation ladder.
    pub fn trade_violations_on(&self, day: &str) -> usize {
        self.viols.iter().filter(|v| v.kind == "trade" && v.day == day).count()
    }

    /// Discipline score 0..100: mean of "% of trades that followed the plan" and "% of trading
    /// days without a trade-rule violation". No trades yet = 100.
    pub fn score(&self) -> u32 {
        let (t_ok, t_all, d_ok, d_all) = self.compliance();
        ((pct(t_ok, t_all) + pct(d_ok, d_all)) / 2.0).round() as u32
    }

    fn day_map(&self) -> BTreeMap<&str, bool> {
        // day -> clean? A day exists once it has a trade or a violation.
        let mut days: BTreeMap<&str, bool> = BTreeMap::new();
        for t in &self.trades {
            days.entry(t.day.as_str()).or_insert(true);
        }
        for v in self.viols.iter().filter(|v| v.kind == "trade") {
            days.insert(v.day.as_str(), false);
        }
        days
    }

    fn compliance(&self) -> (usize, usize, usize, usize) {
        let t_ok = self.trades.iter().filter(|t| t.rules.is_empty()).count();
        let days = self.day_map();
        let d_ok = days.values().filter(|clean| **clean).count();
        (t_ok, self.trades.len(), d_ok, days.len())
    }

    /// Consecutive most recent trading days without a trade-rule violation.
    pub fn clean_streak(&self) -> u32 {
        self.day_map().values().rev().take_while(|clean| **clean).count() as u32
    }

    /// GET /v1/stats limited to days >= `from` (KILLJOY Free keeps a short history).
    /// `from` empty = everything. The data files are never trimmed, only the view.
    pub fn stats_json_since(&self, today: &str, from: &str) -> serde_json::Value {
        if from.is_empty() {
            return self.stats_json(today);
        }
        let view = Tracker {
            dir: self.dir.clone(),
            trades: self.trades.iter().filter(|t| t.day.as_str() >= from).cloned().collect(),
            viols: self.viols.iter().filter(|v| v.day.as_str() >= from).cloned().collect(),
            seen_trades: HashSet::new(),
            last_seq: HashMap::new(),
            logged_breaches: HashSet::new(),
            good: Vec::new(),
            honour: self.honour.iter().filter(|h| h.day.as_str() >= from).cloned().collect(),
            mirror: Vec::new(),
        };
        let mut v = view.stats_json(today);
        v["history_from"] = serde_json::Value::from(from);
        v
    }

    /// GET /v1/stats. Also the source of the device recap fields.
    pub fn stats_json(&self, today: &str) -> serde_json::Value {
        let (t_ok, t_all, d_ok, d_all) = self.compliance();
        let compliant: Vec<&TradeRec> = self.trades.iter().filter(|t| t.rules.is_empty()).collect();
        let breaking: Vec<&TradeRec> = self.trades.iter().filter(|t| !t.rules.is_empty()).collect();

        let mut by_rule: BTreeMap<&str, (usize, f64, BTreeSet<(&str, u64)>)> = BTreeMap::new();
        for v in &self.viols {
            by_rule.entry(v.rule.as_str()).or_default().0 += 1;
        }
        for t in &breaking {
            for r in &t.rules {
                let e = by_rule.entry(r.as_str()).or_default();
                if e.2.insert((t.account.as_str(), t.id)) {
                    e.1 += t.pnl;
                }
            }
        }
        let by_rule: Vec<serde_json::Value> = by_rule
            .iter()
            .map(|(rule, (count, pnl, trades))| {
                serde_json::json!({"rule": rule, "violations": count, "trades": trades.len(), "pnl": round2(*pnl)})
            })
            .collect();

        let today_trades: Vec<&TradeRec> = self.trades.iter().filter(|t| t.day == today).collect();
        let today_viols: Vec<&str> =
            self.viols.iter().filter(|v| v.day == today).map(|v| v.rule.as_str()).collect();
        let recent: Vec<&ViolRec> = self.viols.iter().rev().take(50).collect();

        let avg = |v: &[&TradeRec]| if v.is_empty() { 0.0 } else { v.iter().map(|t| t.pnl).sum::<f64>() / v.len() as f64 };
        serde_json::json!({
            "discipline_score": self.score(),
            "clean_day_streak": self.clean_streak(),
            "trades": { "total": t_all, "compliant": t_ok, "compliant_pct": pct(t_ok, t_all) },
            "days": { "total": d_all, "clean": d_ok, "clean_pct": pct(d_ok, d_all) },
            // "Cost of breaking your rules": the user's own results, split by compliance.
            "cost_of_breaking": {
                "compliant": bucket(&compliant),
                "breaking": bucket(&breaking),
                "breaking_total_pnl": round2(breaking.iter().map(|t| t.pnl).sum::<f64>()),
                "avg_pnl_gap": round2(avg(&compliant) - avg(&breaking)),
            },
            "by_rule": by_rule,
            "good": self.good_json(),
            // Honour rules are self-reported: confirmed or skipped, never checked by KILLJOY.
            "honour": self.honour_json(),
            "today": {
                "day": today,
                "trades": today_trades.len(),
                "compliant": today_trades.iter().filter(|t| t.rules.is_empty()).count(),
                "pnl": round2(today_trades.iter().map(|t| t.pnl).sum::<f64>()),
                "violations": today_viols,
            },
            "recent_violations": recent,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{ClosedTrade, ViolationReport};

    fn tracker() -> Tracker {
        let dir = std::env::temp_dir().join(format!("killjoy-trk-test-{}-{:x}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        Tracker::load(&dir)
    }

    fn report(viol: Vec<ViolationReport>, closed: Vec<ClosedTrade>) -> AccountStats {
        AccountStats { source: "mt5".into(), account: "1".into(), viol, closed, ..Default::default() }
    }

    fn v(seq: u64, rule: &str, ticket: u64) -> ViolationReport {
        ViolationReport { seq, rule: rule.into(), ticket, symbol: "EURUSD".into(), action: "closed".into(), ts: 0 }
    }

    fn c(id: u64, pnl: f64) -> ClosedTrade {
        ClosedTrade { id, sym: "EURUSD".into(), lots: 1.0, pnl, t: 0, risk: 50.0, tag: "Breakout".into(), ..Default::default() }
    }

    #[test]
    fn clean_losing_trade_is_celebrated_and_broken_winner_is_not() {
        let mut t = tracker();
        t.ingest(&report(vec![v(1, "risk", 2)], vec![c(1, -50.0), c(2, 400.0)]), "2026-11-30", 1);
        let clean: Vec<_> = t.good.iter().filter(|e| e["e"] == "clean_trade").collect();
        assert_eq!(clean.len(), 1);
        assert_eq!(clean[0]["r"], -1.0); // lost 1R, followed every rule
        assert_eq!(clean[0]["n"], 1);
        let s = t.stats_json("2026-11-30");
        assert_eq!(s["good"]["clean_trades"], 1);
        assert_eq!(s["good"]["avg_r_clean"], -1.0);
        assert_eq!(s["good"]["avg_r_broken"], 8.0);
        assert!(s["good"]["made_money_following_plan"].is_null());
    }

    #[test]
    fn clean_day_streak_best_tag_and_trade_milestone() {
        let mut t = tracker();
        let mut id = 0;
        for day in ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"] {
            let trades: Vec<ClosedTrade> = (0..2).map(|_| { id += 1; c(id, 75.0) }).collect();
            t.ingest(&report(vec![], trades), day, 1);
        }
        assert!(t.good.iter().any(|e| e["e"] == "milestone" && e["k"] == "trades" && e["v"] == 10));
        t.good.clear();
        t.close_day("2026-11-27", "2026-11-30"); // Friday closed, Monday started: week is over
        assert!(t.good.iter().any(|e| e["e"] == "clean_day" && e["streak"] == 5 && e["best"] == 5));
        assert!(t.good.iter().any(|e| e["e"] == "milestone" && e["k"] == "streak" && e["v"] == 5));
        assert!(t.good.iter().any(|e| e["e"] == "milestone" && e["k"] == "week"));
        let s = t.stats_json("2026-11-30");
        assert_eq!(s["good"]["best_setup"]["tag"], "breakout");
        assert_eq!(s["good"]["made_money_following_plan"], 750.0);
        assert_eq!(s["good"]["personal_bests"]["longest_clean_streak"], 5);
        assert_eq!(s["good"]["next_milestone"], 50);
    }

    #[test]
    fn stopping_at_a_limit_is_plan_followed() {
        let mut t = tracker();
        t.record_account_breach("max_trades", "2026-11-30", 1);
        assert_eq!(t.good[0]["e"], "plan_followed");
        assert_eq!(t.good[0]["rule"], "max_trades");
    }

    #[test]
    fn empty_tracker_scores_100() {
        let t = tracker();
        assert_eq!(t.score(), 100);
        assert_eq!(t.clean_streak(), 0);
    }

    #[test]
    fn ingest_is_idempotent_and_links_violations_to_trades() {
        let mut t = tracker();
        let r = report(vec![v(1, "no_sl", 77)], vec![c(77, -40.0), c(78, 25.0)]);
        assert_eq!(t.ingest(&r, "2026-11-30", 100).len(), 1);
        assert_eq!(t.ingest(&r, "2026-11-30", 101).len(), 0); // same report again
        assert_eq!(t.trades.len(), 2);
        assert_eq!(t.trades[0].rules, vec!["no_sl"]);
        assert!(t.trades[1].rules.is_empty());
        assert_eq!(t.trade_violations_on("2026-11-30"), 1);
        // survives a restart
        let again = Tracker::load(&t.dir);
        assert_eq!((again.trades.len(), again.viols.len()), (2, 1));
        assert_eq!(again.last_seq.get("mt5:1"), Some(&1));
    }

    #[test]
    fn score_streak_and_cost() {
        let mut t = tracker();
        t.ingest(&report(vec![v(1, "risk", 1)], vec![c(1, -100.0), c(2, 30.0)]), "2026-11-26", 1);
        t.ingest(&report(vec![], vec![c(3, 50.0)]), "2026-11-27", 2);
        t.ingest(&report(vec![], vec![c(4, -10.0)]), "2026-11-30", 3);
        // trades: 3 of 4 compliant = 75 %, days: 2 of 3 clean = 66.7 % -> 71
        assert_eq!(t.score(), 71);
        assert_eq!(t.clean_streak(), 2);
        let s = t.stats_json("2026-11-30");
        assert_eq!(s["cost_of_breaking"]["breaking"]["pnl"], -100.0);
        assert_eq!(s["cost_of_breaking"]["compliant"]["pnl"], 70.0);
        assert_eq!(s["cost_of_breaking"]["compliant"]["trades"], 3);
        assert_eq!(s["today"]["trades"], 1);
        assert_eq!(s["by_rule"][0]["rule"], "risk");
    }

    #[test]
    fn account_breach_is_logged_once_and_does_not_dirty_the_day() {
        let mut t = tracker();
        t.ingest(&report(vec![], vec![c(1, -200.0)]), "2026-11-30", 1);
        t.record_account_breach("max_loss", "2026-11-30", 2);
        t.record_account_breach("max_loss", "2026-11-30", 3);
        assert_eq!(t.viols.len(), 1);
        assert_eq!(t.trade_violations_on("2026-11-30"), 0);
        assert_eq!(t.clean_streak(), 1); // stopping at the limit IS following the plan
    }
}
