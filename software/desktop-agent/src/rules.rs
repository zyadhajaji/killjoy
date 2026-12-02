//! Account rules of the rulebook. Pure functions over (rules, latest account stats, local time).
//!
//! Two kinds of result:
//!   * breaches  - sticky. The agent latches a day lock (week lock for `weekly_loss`) and asks
//!                 the device to LOCK. Every breach string starts with its rule id:
//!                 max_trades | max_loss | loss_streak | weekly_loss | profit_target
//!   * schedule  - not sticky: outside the allowed windows, or past the flat time. Clears by
//!                 itself (a window opens / the day resets).
//!
//! Rules are evaluated per account: any single account breaching locks everything.
//! Trade rules (symbols, risk, SL, ...) are not here: the platform bridge enforces those and
//! reports violations; see tracker.rs and the escalation ladder in agent.rs.

use crate::rulebook::{AccountRules, CountMode, Limit, SessionWindow, DAYS};
use crate::state::AccountStats;
use anyhow::{anyhow, Result};
use chrono::{DateTime, Datelike, Duration, Local, NaiveDateTime, NaiveTime, TimeZone, Utc, Weekday};
use chrono_tz::Tz;

#[derive(Debug, Default, PartialEq)]
pub struct Evaluation {
    pub breaches: Vec<String>,
    pub schedule: Vec<String>,
}

pub fn parse_hm(s: &str) -> Result<NaiveTime> {
    NaiveTime::parse_from_str(s.trim(), "%H:%M").map_err(|e| anyhow!("bad time '{s}' (want HH:MM): {e}"))
}

/// Has `value` reached the limit? `base` is the balance the percentage refers to.
fn hit(limit: &Limit, value: f64, base: f64) -> Option<String> {
    if limit.amount > 0.0 && value >= limit.amount {
        return Some(format!("{value:.2}/{:.2}", limit.amount));
    }
    if limit.pct > 0.0 && base > 0.0 {
        let pct = value / base * 100.0;
        if pct >= limit.pct {
            return Some(format!("{pct:.2}%/{:.2}%", limit.pct));
        }
    }
    None
}

/// `now` is the PC's local wall clock (day reset, flat time); `now_utc` is the same instant,
/// used for windows that carry their own time zone.
pub fn evaluate(rules: &AccountRules, stats: &[AccountStats], now: NaiveDateTime, now_utc: DateTime<Utc>) -> Evaluation {
    let mut out = Evaluation::default();

    for s in stats {
        let who = s.key();
        let floating = if rules.include_floating { s.floating_pnl } else { 0.0 };

        if rules.max_trades_per_day > 0 {
            let n = match rules.count_mode {
                CountMode::Opened => s.trades_opened,
                CountMode::Closed => s.trades_closed,
            };
            if n >= rules.max_trades_per_day {
                out.breaches.push(format!("max_trades {n}/{} ({who})", rules.max_trades_per_day));
            }
        }

        let day_pnl = s.realized_pnl + floating;
        if let Some(d) = hit(&rules.max_daily_loss, -day_pnl, s.day_start_balance) {
            out.breaches.push(format!("max_loss {d} ({who})"));
        }

        if rules.max_consecutive_losses > 0 && s.consecutive_losses >= rules.max_consecutive_losses {
            out.breaches.push(format!(
                "loss_streak {}/{} ({who})",
                s.consecutive_losses, rules.max_consecutive_losses
            ));
        }

        // Week-to-date realized P&L comes from the bridge (it includes today).
        let week_pnl = s.week_realized_pnl + floating;
        let week_start_balance = s.balance - s.week_realized_pnl;
        if let Some(d) = hit(&rules.weekly_loss, -week_pnl, week_start_balance) {
            out.breaches.push(format!("weekly_loss {d} ({who})"));
        }

        if let Some(d) = hit(&rules.daily_profit_target, day_pnl, s.day_start_balance) {
            out.breaches.push(format!("profit_target {d} ({who})"));
        }
    }

    if !rules.windows.is_empty() && !rules.windows.iter().any(|w| in_session(w, window_clock(w, now_utc, now))) {
        out.schedule.push("schedule:window".to_string());
    }
    if past_flat_time(rules, now) {
        out.schedule.push("schedule:flat_time".to_string());
    }
    out
}

/// True from the flat time until the next day reset.
pub fn past_flat_time(rules: &AccountRules, now: NaiveDateTime) -> bool {
    let (Ok(flat), Ok(reset)) = (parse_hm(&rules.flat_time), parse_hm(&rules.day_reset)) else {
        return false; // flat time off (or unparsable; validation rejects that earlier)
    };
    let day_start = prev_reset(now, reset);
    let mut flat_at = day_start.date().and_time(flat);
    if flat_at < day_start {
        flat_at += Duration::days(1);
    }
    now >= flat_at
}

/// The wall clock a window is written in: its own time zone (DST from the tz database), or
/// the PC's local time when it has none.
pub fn window_clock(w: &SessionWindow, now_utc: DateTime<Utc>, local: NaiveDateTime) -> NaiveDateTime {
    match w.tz.parse::<Tz>() {
        Ok(tz) if !w.tz.is_empty() => now_utc.with_timezone(&tz).naive_local(),
        _ => local,
    }
}

/// The next allowed session: (name, unix start). None when there are no windows. Used for the
/// device's "NY SESSION STARTS IN 1H 35M" countdown while outside every window.
pub fn next_session(windows: &[SessionWindow], now_utc: DateTime<Utc>, local: NaiveDateTime) -> Option<(String, i64)> {
    let mut best: Option<(String, i64)> = None;
    for w in windows {
        let Ok(start) = parse_hm(&w.start) else { continue };
        let clock = window_clock(w, now_utc, local);
        for add in 0..8 {
            let date = clock.date() + Duration::days(add);
            let candidate = date.and_time(start);
            if candidate <= clock || !day_matches(w, date.weekday()) {
                continue;
            }
            // Back to an absolute instant. A start inside a DST gap is skipped to the next day.
            let epoch = match w.tz.parse::<Tz>() {
                Ok(tz) if !w.tz.is_empty() => tz.from_local_datetime(&candidate).earliest().map(|d| d.timestamp()),
                _ => Local.from_local_datetime(&candidate).earliest().map(|d| d.timestamp()),
            };
            let Some(epoch) = epoch else { continue };
            if best.as_ref().map_or(true, |(_, b)| epoch < *b) {
                let name = if w.name.is_empty() { "SESSION".to_string() } else { w.name.to_uppercase() };
                best = Some((name, epoch));
            }
            break;
        }
    }
    best
}

fn day_key(d: Weekday) -> &'static str {
    DAYS[d.num_days_from_monday() as usize]
}

fn day_matches(w: &SessionWindow, d: Weekday) -> bool {
    w.days.is_empty() || w.days.iter().any(|x| x.eq_ignore_ascii_case(day_key(d)))
}

/// `now` must already be in the window's own clock (see `window_clock`).
/// A window that fails to parse is treated as closed (fail-closed); rulebook validation
/// rejects such windows before sealing anyway.
pub fn in_session(w: &SessionWindow, now: NaiveDateTime) -> bool {
    let (Ok(start), Ok(end)) = (parse_hm(&w.start), parse_hm(&w.end)) else {
        return false;
    };
    let t = now.time();
    let today = now.date().weekday();
    if start <= end {
        day_matches(w, today) && t >= start && t < end
    } else {
        // Crosses midnight: the "days" refer to the day the window STARTS on.
        (day_matches(w, today) && t >= start) || (day_matches(w, today.pred()) && t < end)
    }
}

/// Most recent day reset at or before `now`.
pub fn prev_reset(now: NaiveDateTime, reset: NaiveTime) -> NaiveDateTime {
    let today = now.date().and_time(reset);
    if now >= today {
        today
    } else {
        today - Duration::days(1)
    }
}

pub fn next_reset(now: NaiveDateTime, reset: NaiveTime) -> NaiveDateTime {
    prev_reset(now, reset) + Duration::days(1)
}

/// Next day reset that falls on the first day of the trading week.
pub fn next_week_reset(now: NaiveDateTime, reset: NaiveTime, week_start: &str) -> NaiveDateTime {
    let mut t = next_reset(now, reset);
    for _ in 0..7 {
        if day_key(t.weekday()) == week_start {
            break;
        }
        t += Duration::days(1);
    }
    t
}

/// Local wall-clock time -> unix seconds. DST gaps fall back to treating the value as UTC.
pub fn local_unix(naive: NaiveDateTime) -> i64 {
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|d| d.timestamp())
        .unwrap_or_else(|| naive.and_utc().timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(y: i32, m: u32, d: u32, hh: u32, mm: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(hh, mm, 0).unwrap()
    }

    /// Windows in these tests have no tz, so the UTC instant is irrelevant.
    fn ev(rules: &AccountRules, stats: &[AccountStats], now: NaiveDateTime) -> Evaluation {
        evaluate(rules, stats, now, Utc::now())
    }

    fn acct() -> AccountStats {
        AccountStats {
            source: "mt5".into(),
            account: "1".into(),
            balance: 10_000.0,
            day_start_balance: 10_000.0,
            ..Default::default()
        }
    }

    // 2026-11-30 is a Monday.
    fn mon(hh: u32, mm: u32) -> NaiveDateTime {
        at(2026, 11, 30, hh, mm)
    }

    #[test]
    fn no_rules_no_breach() {
        let mut s = acct();
        s.trades_opened = 99;
        s.realized_pnl = -9_999.0;
        assert_eq!(ev(&AccountRules::default(), &[s], mon(10, 0)), Evaluation::default());
    }

    #[test]
    fn max_trades_breaches_at_limit() {
        let rules = AccountRules { max_trades_per_day: 3, ..Default::default() };
        let mut s = acct();
        s.trades_opened = 2;
        assert!(ev(&rules, &[s.clone()], mon(10, 0)).breaches.is_empty());
        s.trades_opened = 3;
        assert_eq!(ev(&rules, &[s], mon(10, 0)).breaches, vec!["max_trades 3/3 (mt5:1)"]);
    }

    #[test]
    fn daily_loss_amount_pct_and_floating() {
        let mut rules = AccountRules { max_daily_loss: Limit { amount: 200.0, pct: 0.0 }, ..Default::default() };
        let mut s = acct();
        s.realized_pnl = -120.0;
        s.floating_pnl = -90.0;
        assert!(ev(&rules, &[s.clone()], mon(10, 0)).breaches[0].starts_with("max_loss "));
        rules.include_floating = false;
        assert!(ev(&rules, &[s.clone()], mon(10, 0)).breaches.is_empty());
        rules.max_daily_loss = Limit { amount: 0.0, pct: 1.0 }; // 1% of 10k = 100
        assert_eq!(ev(&rules, &[s], mon(10, 0)).breaches.len(), 1);
    }

    #[test]
    fn loss_streak_weekly_loss_and_profit_target() {
        let rules = AccountRules {
            max_consecutive_losses: 3,
            weekly_loss: Limit { amount: 500.0, pct: 0.0 },
            daily_profit_target: Limit { amount: 300.0, pct: 0.0 },
            ..Default::default()
        };
        let mut s = acct();
        s.consecutive_losses = 3;
        assert!(ev(&rules, &[s.clone()], mon(10, 0)).breaches[0].starts_with("loss_streak "));
        s.consecutive_losses = 0;
        s.week_realized_pnl = -480.0;
        s.floating_pnl = -30.0;
        assert!(ev(&rules, &[s.clone()], mon(10, 0)).breaches[0].starts_with("weekly_loss "));
        s.week_realized_pnl = 0.0;
        s.floating_pnl = 0.0;
        s.realized_pnl = 310.0;
        assert!(ev(&rules, &[s], mon(10, 0)).breaches[0].starts_with("profit_target "));
    }

    #[test]
    fn window_and_weekday() {
        let w = SessionWindow { days: vec!["mon".into()], start: "08:00".into(), end: "11:30".into(), ..Default::default() };
        assert!(in_session(&w, mon(8, 0)));
        assert!(in_session(&w, mon(11, 29)));
        assert!(!in_session(&w, mon(11, 30)));
        assert!(!in_session(&w, at(2026, 12, 1, 9, 0))); // Tuesday
        let rules = AccountRules { windows: vec![w], ..Default::default() };
        assert_eq!(ev(&rules, &[], mon(12, 0)).schedule, vec!["schedule:window"]);
        assert!(ev(&rules, &[], mon(9, 0)).schedule.is_empty());
    }

    #[test]
    fn overnight_window_belongs_to_start_day() {
        let w = SessionWindow { days: vec!["mon".into()], start: "22:00".into(), end: "02:00".into(), ..Default::default() };
        assert!(in_session(&w, mon(23, 0))); // Monday night
        assert!(in_session(&w, at(2026, 12, 1, 1, 0))); // Tuesday 01:00, started Monday
        assert!(!in_session(&w, mon(1, 0))); // Monday 01:00, would have started Sunday
    }

    #[test]
    fn flat_time_runs_until_the_day_reset() {
        let mut rules = AccountRules { flat_time: "16:45".into(), ..Default::default() };
        assert!(!past_flat_time(&rules, mon(16, 44)));
        assert!(past_flat_time(&rules, mon(16, 45)));
        assert!(past_flat_time(&rules, mon(23, 59)));
        assert!(!past_flat_time(&rules, at(2026, 12, 1, 0, 0))); // new day at 00:00
        // Futures-style day: reset 17:00, flat 16:45 -> locked for the last 15 minutes only.
        rules.day_reset = "17:00".into();
        assert!(past_flat_time(&rules, mon(16, 50)));
        assert!(!past_flat_time(&rules, mon(17, 0)));
        assert!(!past_flat_time(&rules, mon(9, 0)));
        rules.flat_time.clear();
        assert!(!past_flat_time(&rules, mon(23, 0)));
    }

    #[test]
    fn named_sessions_follow_their_own_time_zone_and_dst() {
        let london = SessionWindow {
            name: "London".into(),
            tz: "Europe/London".into(),
            days: vec!["mon".into(), "tue".into(), "wed".into(), "thu".into(), "fri".into()],
            start: "08:00".into(),
            end: "16:30".into(),
        };
        let utc = |y, m, d, hh, mm| Utc.with_ymd_and_hms(y, m, d, hh, mm, 0).unwrap();
        let any_local = mon(0, 0); // ignored: the window has its own tz
        // Summer (BST = UTC+1): 07:30 UTC is 08:30 in London -> open. Wednesday 1 July 2026.
        assert!(in_session(&london, window_clock(&london, utc(2026, 7, 1, 7, 30), any_local)));
        // Winter (GMT): 07:30 UTC is 07:30 in London -> not yet. Tuesday 1 December 2026.
        let winter = utc(2026, 12, 1, 7, 30);
        assert!(!in_session(&london, window_clock(&london, winter, any_local)));
        let rules = AccountRules { windows: vec![london.clone()], ..Default::default() };
        assert_eq!(evaluate(&rules, &[], any_local, winter).schedule, vec!["schedule:window"]);
        // ... and the device is told when it opens: 08:00 London = 08:00 UTC, 30 minutes away.
        assert_eq!(next_session(&[london.clone()], winter, any_local), Some(("LONDON".to_string(), utc(2026, 12, 1, 8, 0).timestamp())));
        // Friday after the close -> Monday 08:00, the weekend is skipped.
        let friday_evening = utc(2026, 12, 4, 20, 0);
        assert_eq!(next_session(&[london], friday_evening, any_local).unwrap().1, utc(2026, 12, 7, 8, 0).timestamp());
    }

    #[test]
    fn reset_boundaries() {
        let reset = parse_hm("17:00").unwrap();
        assert_eq!(prev_reset(mon(18, 0), reset), mon(17, 0));
        assert_eq!(prev_reset(mon(9, 0), reset), at(2026, 11, 29, 17, 0));
        assert_eq!(next_reset(mon(9, 0), reset), mon(17, 0));
        let midnight = parse_hm("00:00").unwrap();
        // Monday 10:00 -> next Monday 00:00; Sunday 23:00 -> Monday 00:00 one hour later.
        assert_eq!(next_week_reset(mon(10, 0), midnight, "mon"), at(2026, 12, 7, 0, 0));
        assert_eq!(next_week_reset(at(2026, 11, 29, 23, 0), midnight, "mon"), mon(0, 0));
    }
}
