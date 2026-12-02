//! The enforcement loop. One tick every 500 ms:
//!
//!   1. collect lock reasons (pairing, rulebook, device state, dead link, day lock, cooldown,
//!      windows / flat time)
//!   2. LOCKED = at least one reason. There is no code path that unlocks on its own initiative:
//!      a reason has to disappear (device says UNLOCKED with a valid signature, a lock expires
//!      at the reset, a window opens).
//!   3. on a transition, apply or remove the hosts block and persist the state
//!   4. while LOCKED, keep killing blocklisted processes and keep the hosts block in place
//!
//! The rules come from the sealed rulebook (rulebook.rs), never from the config file:
//!   * account rules  -> rules.rs, evaluated here every tick; a breach starts a DAY LOCK
//!                       (week lock for weekly_loss)
//!   * trade rules    -> enforced by the bridge; each violation it reports climbs the
//!                       ESCALATION LADDER here: warn -> timed cooldown lock -> day lock
//!   * ritual rules   -> checklist text and rulebook hash are pushed to the device
//!
//! How this lines up with the device (hardware/HARDWARE.md 6.1, 6.2, 6.6):
//!   * The device runs the day: IDLE (LOCKED/"idle") -> session (UNLOCKED) -> break
//!     (COOLDOWN/"break") -> IDLE -> second session. All of those are ordinary lock reasons
//!     here ("device:idle", "device:break"); none of them starts a day lock, clears the day's
//!     stats, or flattens positions.
//!   * A day lock ("hold") survives restarts. While it is active the agent keeps sending
//!     lock_req(until) whenever the device is UNLOCKED or its own `until` is earlier than ours.
//!     That covers a breach that happened while the link was down: the request goes out as soon
//!     as the link is back, while the device still reports agent_missing / reboot, so its 3 s
//!     quick resume cannot skip the lock.
//!   * Trade and P&L numbers are per day. They are only dropped at the day reset.
//!
//! Fail-closed points:
//!   * no pairing key -> LOCKED with reason "unpaired" (fresh install, or a reinstall that wiped
//!     the key). Not configurable in release builds.
//!   * no sealed rulebook -> LOCKED with reason "no_rulebook"
//!   * no verified device heartbeat -> LOCKED
//!   * persisted LOCKED, day lock and cooldown survive reboot / agent restart
//!   * hosts block is re-applied if someone edits it out
//!   * MT5 running without a reporting bridge EA is closed (require_mt5_bridge)

use crate::blocker::{hosts, process::ProcessWatchdog};
use crate::config::{Config, OnLock, WindowEnd};
use crate::rulebook::{AccountRules, Escalation};
use crate::state::{
    load_pairing_key, AccountStats, DeviceState, Hold, Persisted, Shared, SharedRef, SOFT_DEVICE_REASONS,
};
use crate::{bridge, device, reports, rules, tracker, vault};
use anyhow::Result;
use chrono::{Local, Timelike, Utc};
use log::{error, info, warn};
use serde_json::json;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const TICK: Duration = Duration::from_millis(500);
const LOCK_REQ_EVERY: Duration = Duration::from_secs(3);
const STATUS_EVERY: Duration = Duration::from_secs(2);
const HOSTS_CHECK_EVERY: Duration = Duration::from_secs(10);
/// The device caps lock_req.until at now + 36 h. For a longer lock (weekly loss) we only ask
/// for the next 24 h and ask again as time passes, instead of re-sending every 3 s.
const DEVICE_UNTIL_HORIZON_S: i64 = 24 * 3600;

/// Terminals that have a bridge plugin. Only these get the flatten window and the
/// "running without a bridge" check.
#[cfg(not(target_os = "macos"))]
const BRIDGED_TERMINALS: [&str; 1] = ["terminal64.exe"];
/// macOS: MetaTrader 5 is an app bundle that runs terminal64.exe under Wine.
#[cfg(target_os = "macos")]
const BRIDGED_TERMINALS: [&str; 2] = ["terminal64.exe", "metatrader 5"];

/// Compile-time switch (Cargo feature `bench`). There is deliberately no runtime equivalent.
const BENCH: bool = cfg!(feature = "bench");
use crate::edition::FREE;

fn due(last: Option<Instant>, every: Duration) -> bool {
    last.map_or(true, |t| t.elapsed() >= every)
}

/// The device cuts reasons to 24 characters; send the rule id only ("max_loss").
fn short_reason(reason: &str) -> &str {
    reason.split_whitespace().next().unwrap_or("rule")
}

/// May this set of reasons force-close positions? Only a day lock (rule breach, third strike,
/// kill switch) or a hard device lock. Unpaired, no rulebook, idle, break, used-up sessions, a
/// link glitch, a reboot, a cooldown and the schedule never do.
fn may_flatten(reasons: &[String]) -> bool {
    reasons.iter().any(|r| {
        r.starts_with("day_lock:")
            || r.strip_prefix("device:").map_or(false, |why| !SOFT_DEVICE_REASONS.contains(&why))
    })
}

/// A quote frame older than this is not forwarded (the agent ticks at 2 Hz, the bridge too).
const QUOTE_MAX_AGE: Duration = Duration::from_secs(3);
const NEWS_EVERY: Duration = Duration::from_secs(5);
const NEXT_EVERY: Duration = Duration::from_secs(10);

/// May prices go to the device? Only when nothing but "not armed yet" / "window not open yet"
/// is holding the lock. Any real lock (day lock, cooldown, break, kill switch, link trouble,
/// flat time, not set up) means no prices.
fn quotes_allowed(reasons: &[String]) -> bool {
    reasons.iter().all(|r| r == "device:idle" || r == "schedule:window")
}

/// Escalation ladder: what the n-th (1-based) trade-rule violation of the day costs.
/// The last configured step repeats.
fn ladder_step(esc: &Escalation, n: usize) -> &str {
    match esc.steps.len() {
        0 => "warn",
        len => esc.steps[(n.max(1) - 1).min(len - 1)].as_str(),
    }
}

pub fn run(cfg: Config, stop: Arc<AtomicBool>, locked_flag: Arc<AtomicBool>) -> Result<()> {
    let data_dir: PathBuf = cfg.paths.state_file.parent().map(PathBuf::from).unwrap_or_default();

    let mut persisted = Persisted::load(&cfg.paths.state_file);
    if persisted.locked {
        warn!("starting LOCKED (persisted): {:?}", persisted.reasons);
    }
    vault::init(&data_dir); // before anything reads the encrypted data files
    let key = load_pairing_key(&data_dir, &cfg.device.pairing_key_hex);
    let shared: SharedRef = Arc::new(Mutex::new(Shared::new(&persisted, key, data_dir)));
    shared.lock().unwrap().watchlist = cfg.ticker.symbols.clone();

    let (to_device, outbox) = mpsc::channel::<String>();
    if FREE {
        info!("KILLJOY Free: no device link, rules lock on-screen");
        drop(outbox);
    } else {
        device::spawn(cfg.device.clone(), shared.clone(), outbox);
    }
    bridge::spawn_http(&cfg.bridge, shared.clone(), to_device.clone())?;
    bridge::spawn_files(&cfg.bridge, shared.clone());

    let mut watchdog = ProcessWatchdog::new(&cfg.blocklist.processes);
    let bridged: HashSet<String> = BRIDGED_TERMINALS.iter().map(|s| s.to_string()).collect();
    let nothing: HashSet<String> = HashSet::new();

    let hb_timeout = Duration::from_millis(cfg.device.heartbeat_timeout_ms);
    let link_grace = Duration::from_secs(cfg.device.link_loss_grace_s);
    let kill_grace = Duration::from_secs(cfg.blocklist.kill_grace_s);
    let window = Duration::from_secs(cfg.bridge.flatten_window_s);

    // Running without a device is a bench-only option too; a release build ignores the setting.
    let require_device = !FREE && (cfg.device.require_device || !BENCH);
    if BENCH {
        warn!("BENCH BUILD: fail-closed pairing checks are relaxed. Do not ship this binary.");
    } else if !cfg.device.require_device {
        warn!("device.require_device = false is ignored in release builds");
    }

    let mut link_lost_since: Option<Instant> = None;
    let mut applied: Option<bool> = None; // what the hosts file currently reflects
    let mut lock_since = Instant::now();
    let mut last_lock_req: Option<Instant> = None;
    let mut last_status: Option<Instant> = None;
    let mut last_hosts_check: Option<Instant> = None;
    let mut prev_kill: Option<bool> = None; // None until the device has been heard once
    let mut last_news: Option<Instant> = None;
    let mut last_next: Option<Instant> = None;
    let mut next_shown = false;
    let mut quotes_were_ok = false;

    while !stop.load(Ordering::SeqCst) {
        let before = persisted.clone();
        let now = Local::now();
        let now_naive = now.naive_local();
        let now_unix = now.timestamp();

        // ---- rulebook in force (a pending loosening may just have come due) -----------------
        let (rulebook, rb_hash) = {
            let mut s = shared.lock().unwrap();
            if let Some(p) = s.rulebook.apply_due(now_unix) {
                warn!("rulebook loosening in force after cooling-off: {:?}", p.loosened);
                s.record_event("rulebook_loosened", json!({"hash": p.hash, "loosened": p.loosened}));
                s.rb_sync = true;
            }
            (s.rulebook.active().cloned(), s.rulebook.active_hash().to_string())
        };
        let account: AccountRules = rulebook.as_ref().map(|r| r.account.clone()).unwrap_or_default();
        let escalation: Escalation = rulebook.as_ref().map(|r| r.escalation.clone()).unwrap_or_default();
        let reset_time = rules::parse_hm(&account.day_reset).unwrap_or_default();
        let day_start = rules::prev_reset(now_naive, reset_time);
        let day_start_unix = rules::local_unix(day_start);
        let day_end_unix = rules::local_unix(rules::next_reset(now_naive, reset_time));
        let week_end_unix = rules::local_unix(rules::next_week_reset(now_naive, reset_time, &account.week_start));
        let today = day_start.date().format("%Y-%m-%d").to_string();

        let (dev, stats, paired, new_viols, viols_today, rb_sync) = {
            let mut s = shared.lock().unwrap();
            s.day_reset_min = reset_time.hour() * 60 + reset_time.minute();
            s.today = today.clone();
            // Day rollover: close yesterday in the tracker (clean day, streak, milestones).
            if persisted.last_day != today {
                if !persisted.last_day.is_empty() {
                    s.tracker.close_day(&persisted.last_day, &today);
                    // Opt-in email reports (stub transport). Off by default.
                    let week_changed = tracker::periods(&persisted.last_day).0 != tracker::periods(&today).0;
                    reports::on_day_closed(&cfg.reports, &s, &persisted.last_day, week_changed);
                }
                persisted.last_day = today.clone();
            }
            // The day's numbers live until the day reset - not until a session ends.
            s.stats.retain(|_, st| st.received_unix >= day_start_unix);
            let new_viols = std::mem::take(&mut s.new_viols);
            (
                s.device.clone(),
                s.stats.values().cloned().collect::<Vec<AccountStats>>(),
                !s.pairing_key.is_empty(),
                new_viols,
                s.tracker.trade_violations_on(&today),
                s.rb_sync,
            )
        };

        let mut reasons: Vec<String> = Vec::new();

        // ---- 0. set-up gates ---------------------------------------------------------------
        // Founder decision: an unpaired install stays locked. The tray UI sees "unpaired" /
        // "no_rulebook" in the lock reasons and sends the user to pairing / the wizard.
        if !paired && !BENCH && !FREE {
            reasons.push("unpaired".to_string());
        }
        if rulebook.is_none() {
            reasons.push("no_rulebook".to_string());
        }

        // ---- 1. device ------------------------------------------------------------------
        let link_alive = dev.last_valid.map_or(false, |t| t.elapsed() < hb_timeout);
        if link_alive {
            link_lost_since = None;
            if dev.state != DeviceState::Unlocked {
                let why = if dev.reason.is_empty() { "locked" } else { dev.reason.as_str() };
                reasons.push(format!("device:{why}"));
            }
        } else if require_device {
            let since = *link_lost_since.get_or_insert_with(Instant::now);
            // Already locked (e.g. reboot while locked): no grace. Otherwise ride out glitches.
            if before.locked || since.elapsed() >= link_grace {
                reasons.push("device_link_lost".to_string());
            }
        }

        // ---- 2. day lock: expiry -----------------------------------------------------------
        if persisted.hold.as_ref().map_or(false, |h| now_unix >= h.until_unix) {
            info!("day lock expired at the reset");
            persisted.hold = None;
        }

        // ---- 3. day lock: new causes -------------------------------------------------------
        // (a) an account rule of the rulebook
        let eval = match &rulebook {
            Some(_) => rules::evaluate(&account, &stats, now_naive, now.with_timezone(&Utc)),
            None => rules::Evaluation::default(),
        };
        if persisted.hold.is_none() {
            if let Some(breach) = eval.breaches.first() {
                let rule = short_reason(breach);
                // A lost week stays lost until the week turns; everything else until tomorrow.
                let until = if rule == "weekly_loss" { week_end_unix } else { day_end_unix };
                warn!("RULE BREACH: {breach}");
                persisted.hold = Some(Hold { reason: breach.clone(), until_unix: until });
                let mut s = shared.lock().unwrap();
                s.tracker.record_account_breach(rule, &today, now_unix);
                s.record_event("rule_breach", json!({"rule": rule, "detail": breach, "until": until}));
                last_lock_req = None;
            }
        }
        // (b) the kill switch. Take it into our own day lock so the device gets the agent's
        //     day boundary instead of its 12 h fallback, and so it survives a device power cut.
        //     Only a press counts, never a kill-switch lock that is merely still showing
        //     (yesterday's, waiting for the ritual) - that must not start another day.
        //       seen happening          -> until = our next reset
        //       found at agent start-up -> adopt the device's own `until`, never extend it
        if link_alive {
            let kill = dev.state == DeviceState::Locked && dev.reason == "kill_switch";
            let until = match prev_kill {
                Some(false) if kill => Some(day_end_unix),
                None if kill && dev.until_unix > now_unix => Some(dev.until_unix.min(day_end_unix)),
                _ => None,
            };
            if let Some(until) = until.filter(|_| persisted.hold.is_none()) {
                warn!("KILL SWITCH: locked until the day reset");
                persisted.hold = Some(Hold { reason: "kill_switch".to_string(), until_unix: until });
                shared.lock().unwrap().record_event("kill_switch", json!({"until": until}));
                last_lock_req = None;
            }
            prev_kill = Some(kill);
        }
        // (c) the escalation ladder for trade-rule violations reported by a bridge.
        //     1st of the day: the bridge already blocked the trade; the device flashes and
        //     names the rule. 2nd: timed cooldown lock. 3rd: day lock. (Configurable.)
        let first_n = viols_today.saturating_sub(new_viols.len());
        for (i, v) in new_viols.iter().enumerate() {
            let n = first_n + i + 1;
            let step = ladder_step(&escalation, n);
            let mut secs: i64 = 0;
            match step {
                "cooldown" => {
                    secs = i64::from(escalation.cooldown_min) * 60;
                    persisted.cooldown_until_unix = persisted.cooldown_until_unix.max(now_unix + secs);
                    persisted.cooldown_rule = v.rule.clone();
                }
                "day_lock" => {
                    if persisted.hold.is_none() {
                        persisted.hold =
                            Some(Hold { reason: format!("rule_strikes {n} ({})", v.rule), until_unix: day_end_unix });
                        last_lock_req = None;
                    }
                }
                _ => {}
            }
            warn!("violation #{n} today ({}) -> {step}", v.rule);
            shared.lock().unwrap().record_event(
                "rule_violation",
                json!({"rule": v.rule, "n": n, "step": step, "symbol": v.symbol, "account": v.account, "action": v.action}),
            );
            // Device: amber flash + rule name; on "cooldown" it pauses the session for `s` seconds.
            let _ = to_device.send(json!({"t": "viol", "rule": v.rule, "n": n, "step": step, "s": secs}).to_string());
        }

        if persisted.cooldown_until_unix > now_unix {
            reasons.push(format!("cooldown:{}", persisted.cooldown_rule));
        } else if persisted.cooldown_until_unix != 0 {
            persisted.cooldown_until_unix = 0;
            persisted.cooldown_rule.clear();
        }

        if let Some(h) = &persisted.hold {
            reasons.push(format!("day_lock:{}", h.reason));
            // Keep asking until the device is locked with at least our `until`. This deliberately
            // does NOT wait for UNLOCKED: after a link loss the device sits in LOCKED/agent_missing
            // (or /reboot) with no `until`, and a quick resume would otherwise go straight back
            // to a session. lock_req turns that into a day lock; quick resume never applies to it.
            let want = h.until_unix.min(now_unix + DEVICE_UNTIL_HORIZON_S);
            let device_behind = dev.state == DeviceState::Unlocked || dev.until_unix < want;
            if link_alive && device_behind && due(last_lock_req, LOCK_REQ_EVERY) {
                let msg = json!({"t": "lock_req", "reason": short_reason(&h.reason), "until": h.until_unix});
                let _ = to_device.send(msg.to_string());
                last_lock_req = Some(Instant::now());
            }
        }
        reasons.extend(eval.schedule);

        // ---- 4. lock state + what to do with open positions -------------------------------
        let locked = !reasons.is_empty();
        if applied != Some(locked) {
            lock_since = Instant::now();
        }
        let since_lock = lock_since.elapsed();
        // Forced flat time closes positions only if the user opted in when writing the rulebook.
        let flat_close = account.flat_time_auto_close && reasons.iter().any(|r| r == "schedule:flat_time");
        let close_positions = locked
            && (flat_close
                || (may_flatten(&reasons)
                    && match cfg.bridge.on_lock {
                        OnLock::Flatten => true,
                        OnLock::FlattenWindow => cfg.bridge.window_end == WindowEnd::Flatten && since_lock >= window,
                        OnLock::Leave => false,
                    }));
        let mt5_fresh = |s: &&AccountStats| {
            s.source == "mt5" && now_unix - s.received_unix <= cfg.bridge.bridge_stale_s as i64
        };
        let bridge_alive = stats.iter().any(|s| mt5_fresh(&s));
        let open_positions = stats.iter().filter(mt5_fresh).any(|s| s.open_positions > 0);
        // Flatten window: bridged terminals survive while they still hold positions, so the
        // trader can exit (a lock must never stop someone closing a position). The EA closes
        // anything NEW opened in that time. This also covers a clean session end.
        let spare_bridged = locked
            && cfg.bridge.on_lock == OnLock::FlattenWindow
            && open_positions
            && since_lock < window + kill_grace;

        {
            let mut s = shared.lock().unwrap();
            s.lock.locked = locked;
            s.lock.reasons = reasons.clone();
            s.lock.close_positions = close_positions;
            s.lock.hold_until_unix = persisted.hold.as_ref().map_or(0, |h| h.until_unix);
            s.lock.cooldown_until_unix = persisted.cooldown_until_unix;
            s.lock.since_unix = if locked { if before.locked { before.since_unix } else { now_unix } } else { 0 };
            persisted.since_unix = s.lock.since_unix;
        }
        // This flag makes the service refuse STOP (and so uninstall). An install that was never
        // set up (no pairing, no rulebook) must stay removable - nobody may be trapped by
        // software they cannot unlock.
        locked_flag.store(locked && (paired || BENCH) && rulebook.is_some(), Ordering::SeqCst);
        persisted.locked = locked;
        persisted.reasons = reasons.clone();
        persisted.last_ctr = dev.ctr;

        // ---- 5. transition ------------------------------------------------------------------
        if applied != Some(locked) {
            let result = if locked {
                warn!("LOCKED: {reasons:?}");
                hosts::apply(&cfg.paths.hosts_file, &cfg.blocklist.domains)
            } else {
                info!("UNLOCKED");
                hosts::remove(&cfg.paths.hosts_file)
            };
            if let Err(e) = result {
                error!("hosts file update failed (will retry): {e:#}");
            }
            let event = if locked { "locked" } else { "unlocked" };
            shared.lock().unwrap().record_event(event, json!({"reasons": reasons}));
            applied = Some(locked);
            last_hosts_check = Some(Instant::now());
            last_status = None;
        }
        if persisted != before {
            if let Err(e) = persisted.save(&cfg.paths.state_file) {
                error!("cannot persist state: {e}");
            }
        }

        // ---- 6. enforce ---------------------------------------------------------------------
        let killed = if locked && since_lock >= kill_grace {
            let exempt = if spare_bridged { &bridged } else { &nothing };
            watchdog.sweep(true, exempt, &nothing, 0)
        } else if !locked && cfg.bridge.require_mt5_bridge && !bridge_alive {
            watchdog.sweep(false, &nothing, &bridged, cfg.bridge.bridge_grace_s)
        } else {
            Vec::new()
        };
        if !killed.is_empty() {
            info!("closed: {}", killed.join(", "));
        }
        if locked && due(last_hosts_check, HOSTS_CHECK_EVERY) {
            last_hosts_check = Some(Instant::now());
            if !hosts::is_applied(&cfg.paths.hosts_file, &cfg.blocklist.domains) {
                warn!("hosts block missing while locked (tamper or AV rollback) - re-applying");
                shared.lock().unwrap().record_event("tamper_hosts", json!({}));
                if let Err(e) = hosts::apply(&cfg.paths.hosts_file, &cfg.blocklist.domains) {
                    error!("hosts file update failed: {e:#}");
                }
            }
        }

        // ---- 7. device: rulebook + checklist, then status ------------------------------------
        if link_alive && rb_sync {
            // New connection or the rulebook changed. The device stores the hash, shows it, and
            // makes the trader dial through the checklist before ARM.
            let checklist = rulebook.as_ref().map(|r| r.ritual.checklist.clone()).unwrap_or_default();
            let rules_on = rulebook.as_ref().map_or(0, |r| r.active_rules());
            let a_plus = rulebook.as_ref().map_or(false, |r| r.ritual.a_plus_confirm);
            let _ = to_device.send(
                json!({"t": "rb", "hash": rb_hash, "rules": rules_on, "chk": checklist.len(), "aplus": a_plus}).to_string(),
            );
            // Checklist items first, then session honour rules ("h":1 = honour: may be skipped,
            // and the answer comes back as a `hon` message). Per-trade honour rules go as `hq`.
            let session_honour: Vec<String> =
                rulebook.as_ref().map(|r| r.honour("session").iter().map(|t| t.to_string()).collect()).unwrap_or_default();
            let trade_honour: Vec<String> =
                rulebook.as_ref().map(|r| r.honour("trade").iter().map(|t| t.to_string()).collect()).unwrap_or_default();
            let total = checklist.len() + session_honour.len();
            for (i, text) in checklist.iter().enumerate() {
                let _ = to_device.send(json!({"t": "chk", "i": i, "n": total, "text": text}).to_string());
            }
            for (j, text) in session_honour.iter().enumerate() {
                let i = checklist.len() + j;
                let _ = to_device.send(json!({"t": "chk", "i": i, "n": total, "text": text, "h": 1, "hi": j}).to_string());
            }
            let _ = to_device.send(json!({"t": "hq", "n": trade_honour.len()}).to_string());
            for (i, text) in trade_honour.iter().enumerate() {
                let _ = to_device.send(json!({"t": "hq", "i": i, "n": trade_honour.len(), "text": text}).to_string());
            }
            shared.lock().unwrap().rb_sync = false;
        }
        // Status: DAY totals, the agent's day boundary, and the recap numbers. Sent in every
        // state (also before the first ARM) so the device knows `day_end` when it commits the day.
        if link_alive && due(last_status, STATUS_EVERY) {
            last_status = Some(Instant::now());
            // Strictest single account, dial count included (the device takes max(dial, this)).
            let trades = stats.iter().map(|s| s.trades_opened).max().unwrap_or(0);
            let pnl: f64 = stats
                .iter()
                .map(|s| s.realized_pnl + if account.include_floating { s.floating_pnl } else { 0.0 })
                .sum();
            let (score, streak) = {
                let s = shared.lock().unwrap();
                (s.tracker.score(), s.tracker.clean_streak())
            };
            let msg = json!({
                "t": "status", "locked": locked, "reasons": reasons,
                "trades": trades, "pnl": pnl, "day_end": day_end_unix,
                "score": score, "streak": streak, "viol": viols_today, "rb": rb_hash,
            });
            let _ = to_device.send(msg.to_string());
        }

        // ---- 8. positive events: clean trade, plan followed, clean day, milestone ------------
        // Process over P&L. Logged always; shown on the device when it is connected
        // (green sweep for a clean trade, gold for a milestone).
        let good = {
            let mut s = shared.lock().unwrap();
            let good = std::mem::take(&mut s.tracker.good);
            for g in &good {
                let name = g["e"].as_str().unwrap_or("good").to_string();
                s.record_event(&name, g.clone());
            }
            good
        };
        if link_alive {
            for g in &good {
                let _ = to_device.send(g.to_string());
            }
        }

        // ---- 8b. outside every allowed session: tell the device what opens next -------------
        // It shows "NY SESSION STARTS IN 1H 35M 32S" with a lock icon and refuses ARM until then.
        let outside = reasons.iter().any(|r| r == "schedule:window");
        if link_alive && outside && due(last_next, NEXT_EVERY) {
            last_next = Some(Instant::now());
            if let Some((name, at)) = rules::next_session(&account.windows, now.with_timezone(&Utc), now_naive) {
                let _ = to_device.send(json!({"t": "next", "name": name, "at": at}).to_string());
            }
            next_shown = true;
        } else if link_alive && !outside && next_shown {
            // The window opened: clear the countdown ("NY SESSION OPEN. CHECKLIST?").
            let _ = to_device.send(json!({"t": "next", "name": "", "at": 0}).to_string());
            next_shown = false;
            last_next = None;
        }

        // ---- 8c. mirror new trades to the device's encrypted log copy (best effort) ---------
        if link_alive {
            let records = std::mem::take(&mut shared.lock().unwrap().tracker.mirror);
            for d in records {
                let _ = to_device.send(json!({"t": "log", "d": d}).to_string());
            }
        }

        // ---- 9. ticker: watchlist quotes + next high-impact news -----------------------------
        // NEVER while locked: watching the market while locked feeds tilt. "Locked" here means
        // any reason other than the device simply not being armed yet (idle) or the schedule
        // window not being open yet. The device must also blank its ticker on its lock screen
        // by itself; this is the second line, not the only one.
        let quotes_ok = link_alive && quotes_allowed(&reasons);
        if quotes_ok {
            let (quotes, news) = {
                let s = shared.lock().unwrap();
                let fresh = s.quotes_at.map_or(false, |t| t.elapsed() <= QUOTE_MAX_AGE);
                if fresh { (s.quotes.clone(), s.news.clone()) } else { (Vec::new(), None) }
            };
            let n = quotes.len();
            for (i, q) in quotes.iter().enumerate() {
                let msg = json!({"t": "px", "i": i, "n": n, "s": q.s, "b": q.b, "a": q.a, "d": q.d, "c": q.c});
                let _ = to_device.send(msg.to_string());
            }
            if let Some(ev) = news.filter(|_| due(last_news, NEWS_EVERY)) {
                last_news = Some(Instant::now());
                let name: String = ev.name.chars().filter(char::is_ascii).take(24).collect();
                let msg = json!({"t": "news", "cur": ev.cur, "in": (ev.at - now_unix).max(0), "name": name});
                let _ = to_device.send(msg.to_string());
            }
        } else if quotes_were_ok && link_alive {
            // One explicit "clear the ticker" when quotes stop being allowed.
            let _ = to_device.send(json!({"t": "px", "n": 0}).to_string());
        }
        quotes_were_ok = quotes_ok;

        std::thread::sleep(TICK);
    }
    info!("agent loop stopped");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn session_flow_never_flattens() {
        assert!(!may_flatten(&r(&["device:idle"])));
        assert!(!may_flatten(&r(&["device:break"])));
        assert!(!may_flatten(&r(&["device:sessions_done"])));
        assert!(!may_flatten(&r(&["device:agent_missing", "device_link_lost"])));
        assert!(!may_flatten(&r(&["device:reboot", "schedule:window"])));
    }

    #[test]
    fn setup_gates_cooldown_and_flat_time_never_flatten_by_themselves() {
        assert!(!may_flatten(&r(&["unpaired", "no_rulebook", "device:idle"])));
        assert!(!may_flatten(&r(&["cooldown:no_sl"])));
        assert!(!may_flatten(&r(&["schedule:flat_time"]))); // only with flat_time_auto_close
    }

    #[test]
    fn no_quotes_while_locked() {
        assert!(quotes_allowed(&r(&[]))); // session armed
        assert!(quotes_allowed(&r(&["device:idle"]))); // idle screen shows the ticker
        assert!(quotes_allowed(&r(&["device:idle", "schedule:window"]))); // pre-session prep
        for locked in [
            "device:kill_switch", "device:max_loss", "device:break", "device:sessions_done", "device:agent_missing",
            "device_link_lost", "day_lock:max_loss 2.1%/2% (mt5:1)", "cooldown:no_sl", "schedule:flat_time",
            "unpaired", "no_rulebook",
        ] {
            assert!(!quotes_allowed(&r(&["device:idle", locked])), "{locked}");
        }
    }

    #[test]
    fn breach_and_kill_switch_may_flatten() {
        assert!(may_flatten(&r(&["day_lock:max_loss 210.00/200.00 (mt5:1)", "device:idle"])));
        assert!(may_flatten(&r(&["day_lock:rule_strikes 3 (no_sl)"])));
        assert!(may_flatten(&r(&["device:kill_switch"])));
        assert!(may_flatten(&r(&["device:max_trades"])));
    }

    #[test]
    fn reason_sent_to_device_fits_24_chars() {
        assert_eq!(short_reason("max_loss 210.00/200.00 (mt5:5012345)"), "max_loss");
        assert_eq!(short_reason("rule_strikes 3 (no_sl)"), "rule_strikes");
        assert_eq!(short_reason("kill_switch"), "kill_switch");
        for id in ["max_trades", "max_loss", "loss_streak", "weekly_loss", "profit_target", "rule_strikes"] {
            assert!(id.len() <= 24);
        }
    }

    #[test]
    fn ladder_defaults_to_warn_cooldown_day_lock_and_repeats_the_last_step() {
        let esc = Escalation::default();
        assert_eq!(ladder_step(&esc, 1), "warn");
        assert_eq!(ladder_step(&esc, 2), "cooldown");
        assert_eq!(ladder_step(&esc, 3), "day_lock");
        assert_eq!(ladder_step(&esc, 9), "day_lock");
        let strict = Escalation { steps: vec!["day_lock".into()], cooldown_min: 15 };
        assert_eq!(ladder_step(&strict, 1), "day_lock");
    }
}
