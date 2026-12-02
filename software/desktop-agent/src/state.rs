//! Shared in-memory state + the small piece that is persisted so a reboot cannot unlock.

use crate::rulebook::Store;
use crate::tracker::{Tracker, ViolRec};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceState {
    Unlocked,
    Locked,
    Cooldown,
    Unknown,
}

impl DeviceState {
    pub fn parse(s: &str) -> DeviceState {
        match s {
            "UNLOCKED" => DeviceState::Unlocked,
            "LOCKED" => DeviceState::Locked,
            "COOLDOWN" => DeviceState::Cooldown,
            _ => DeviceState::Unknown,
        }
    }
}

/// What the device thread knows. `last_valid` is only refreshed by messages we trust.
#[derive(Debug, Clone)]
pub struct DeviceView {
    pub connected: bool,
    pub last_valid: Option<Instant>,
    pub state: DeviceState,
    pub reason: String,
    /// Device's monotonic state-change counter (persisted on the device and here).
    pub ctr: u64,
    pub cooldown_s: u32,
    /// Unsigned extras from the heartbeat. Display / bookkeeping only, never used to unlock.
    pub until_unix: i64,
    pub resumes: u32,
    pub ui: String,
}

/// Device lock reasons that are part of a normal day and must never flatten positions:
/// not armed yet, break between sessions, all sessions used, link glitch, reboot.
pub const SOFT_DEVICE_REASONS: [&str; 5] = ["idle", "break", "sessions_done", "agent_missing", "reboot"];

#[derive(Debug, Clone, Default)]
pub struct PairView {
    /// Set when the tray UI asked for pairing; a key from the device is only accepted shortly after.
    pub requested: Option<Instant>,
    /// 6-digit code the device is showing; the UI shows it too and the user confirms on the dial.
    pub code: String,
}

/// One report from a platform bridge (MT5 EA, later cBot / NinjaTrader AddOn / API pollers).
/// This is also the JSON body of `POST /v1/report` and of the EA's status file.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AccountStats {
    pub source: String,
    pub account: String,
    pub server: String,
    pub currency: String,
    pub trades_opened: u32,
    pub trades_closed: u32,
    pub realized_pnl: f64,
    pub floating_pnl: f64,
    pub open_positions: u32,
    pub balance: f64,
    pub equity: f64,
    pub day_start_balance: f64,
    pub consecutive_losses: u32,
    /// Realized P&L since the start of the trading week, today included (weekly loss rule).
    pub week_realized_pnl: f64,
    pub algo_enabled: bool,
    pub ts: i64,
    /// Recent trade-rule violations (the bridge repeats the last few; `seq` de-duplicates).
    pub viol: Vec<ViolationReport>,
    /// Positions closed today (repeated in every report; the position id de-duplicates).
    pub closed: Vec<ClosedTrade>,
    /// Set by the agent on receipt (unix seconds); never trusted from the wire.
    #[serde(skip_deserializing)]
    pub received_unix: i64,
    #[serde(skip_serializing)]
    pub token: String,
}

/// One trade-rule violation as reported by a bridge.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ViolationReport {
    /// Monotonic per account, persisted by the bridge.
    pub seq: u64,
    /// Rule id: symbol | risk | lots | no_sl | rr | max_pos | add_loser | cooldown | news
    pub rule: String,
    /// Position id (or order ticket for a cancelled pending order).
    pub ticket: u64,
    pub symbol: String,
    /// closed | cancelled | reduced | logged
    pub action: String,
    pub ts: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClosedTrade {
    /// Position id.
    pub id: u64,
    pub sym: String,
    pub lots: f64,
    /// Net of swap, commission and fees.
    pub pnl: f64,
    /// Close time, unix seconds.
    pub t: i64,
    /// Money at risk at entry, from the first stop loss the bridge saw. 0 = unknown.
    pub risk: f64,
    /// Setup tag (order comment). "" = none.
    pub tag: String,
    /// "buy" | "sell", entry and exit price, last SL / TP. For the export; 0 = unknown.
    pub side: String,
    pub entry: f64,
    pub exit: f64,
    pub sl: f64,
    pub tp: f64,
}

/// One watchlist quote from a bridge. Field names are the wire names of the device's `px`
/// message, kept short on purpose.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Quote {
    /// Symbol as the broker names it.
    pub s: String,
    pub b: f64,
    pub a: f64,
    /// Price digits, so the device can format without float noise.
    pub d: u32,
    /// Change since the previous close, percent.
    pub c: f64,
}

/// Next high-impact calendar event for the watchlist currencies.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct NewsItem {
    pub cur: String,
    /// Event time, unix seconds (UTC).
    pub at: i64,
    pub name: String,
}

/// Body of POST /v1/quotes and of killjoy_px_<login>.json.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct QuoteFrame {
    pub token: String,
    pub q: Vec<Quote>,
    pub news: Option<NewsItem>,
}

impl AccountStats {
    pub fn key(&self) -> String {
        format!("{}:{}", self.source, self.account)
    }
}

#[derive(Debug, Clone, Default)]
pub struct LockView {
    pub locked: bool,
    pub reasons: Vec<String>,
    pub since_unix: i64,
    pub close_positions: bool,
    /// When the latched lock ends (day lock: the reset; 0 = none). For the app's countdown.
    pub hold_until_unix: i64,
    /// When a running cooldown ends (0 = none).
    pub cooldown_until_unix: i64,
}

pub struct Shared {
    pub device: DeviceView,
    pub stats: HashMap<String, AccountStats>,
    pub lock: LockView,
    /// Minutes after local midnight when the trading day resets. Sent to bridges.
    pub day_reset_min: u32,
    /// HMAC key shared with the device. Empty = unpaired (signatures not checked, dev only).
    pub pairing_key: Vec<u8>,
    /// Some(min_chars) while the device's unlock ritual is waiting for the journal text.
    pub journal_need: Option<u32>,
    pub pair: PairView,
    /// Recent events (lock, breach, tamper, resume_glitch, ...). Also appended to events.jsonl;
    /// this is what the accountability-partner sync uploads.
    pub events: VecDeque<serde_json::Value>,
    pub data_dir: PathBuf,
    /// Sealed rulebook, draft and pending loosening.
    pub rulebook: Store,
    pub tracker: Tracker,
    /// Trading day as the agent defines it ("2026-11-30"); set every tick, used when bridges report.
    pub today: String,
    /// Trade-rule violations not yet run through the escalation ladder.
    pub new_viols: Vec<ViolRec>,
    /// The device needs the rulebook hash and checklist (re)sent: new connection or a change.
    pub rb_sync: bool,
    /// Ticker: symbols the bridge should stream (from the config), the latest frame and when
    /// it arrived. Forwarded to the device by agent.rs - never while locked.
    pub watchlist: Vec<String>,
    pub quotes: Vec<Quote>,
    pub quotes_at: Option<Instant>,
    pub news: Option<NewsItem>,
    /// Last Wi-Fi provisioning result reported by the device ("" = never tried).
    pub wifi: String,
    /// "Pull from device": records received so far in the running transfer, None = no transfer.
    pub pull: Option<Vec<String>>,
}

pub const EVENTS_KEPT: usize = 200;
pub const EVENTS_FILE: &str = "events.jsonl";
pub const JOURNAL_FILE: &str = "journal.jsonl";
pub const KEY_FILE: &str = "pairing.key";

/// Append one JSON line (encrypted). Failures are logged, never fatal.
pub fn append_jsonl(path: &Path, value: &serde_json::Value) {
    // Encrypted at rest (vault.rs) once the data key is loaded; plain text before that.
    let line = crate::vault::seal_line(&value.to_string());
    let result = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut f| writeln!(f, "{line}"));
    if let Err(e) = result {
        log::error!("cannot append to {}: {e}", path.display());
    }
}

/// pairing.key (written by pairing) wins over the config override.
pub fn load_pairing_key(data_dir: &Path, config_hex: &str) -> Vec<u8> {
    let from_file = std::fs::read_to_string(data_dir.join(KEY_FILE)).unwrap_or_default();
    let hex_key = if from_file.trim().is_empty() { config_hex.trim() } else { from_file.trim() };
    hex::decode(hex_key).unwrap_or_default()
}

pub type SharedRef = Arc<Mutex<Shared>>;

impl Shared {
    pub fn new(persisted: &Persisted, pairing_key: Vec<u8>, data_dir: PathBuf) -> Shared {
        let rulebook = Store::load(&data_dir);
        let tracker = Tracker::load(&data_dir);
        Shared {
            device: DeviceView {
                connected: false,
                last_valid: None,
                state: DeviceState::Unknown,
                reason: String::new(),
                ctr: persisted.last_ctr,
                cooldown_s: 0,
                until_unix: 0,
                resumes: 0,
                ui: String::new(),
            },
            stats: HashMap::new(),
            // Start from the persisted lock so bridges never see a false "unlocked" at boot.
            lock: LockView {
                locked: persisted.locked,
                reasons: persisted.reasons.clone(),
                since_unix: persisted.since_unix,
                close_positions: false,
                hold_until_unix: persisted.hold.as_ref().map_or(0, |h| h.until_unix),
                cooldown_until_unix: persisted.cooldown_until_unix,
            },
            day_reset_min: 0,
            pairing_key,
            journal_need: None,
            pair: PairView::default(),
            events: VecDeque::new(),
            data_dir,
            rulebook,
            tracker,
            today: String::new(),
            new_viols: Vec::new(),
            rb_sync: true,
            watchlist: Vec::new(),
            quotes: Vec::new(),
            quotes_at: None,
            news: None,
            wifi: String::new(),
            pull: None,
        }
    }

    /// Record something the trader's accountability partner should be able to see.
    pub fn record_event(&mut self, event: &str, detail: serde_json::Value) {
        let entry = serde_json::json!({
            "ts": chrono::Utc::now().timestamp(),
            "event": event,
            "detail": detail,
        });
        append_jsonl(&self.data_dir.join(EVENTS_FILE), &entry);
        self.events.push_back(entry);
        while self.events.len() > EVENTS_KEPT {
            self.events.pop_front();
        }
    }

    /// For the tray UI: GET /v1/device.
    pub fn device_json(&self) -> String {
        let d = &self.device;
        serde_json::json!({
            "connected": d.connected,
            "state": format!("{:?}", d.state).to_uppercase(),
            "reason": d.reason,
            "ui": d.ui,
            "cooldown_s": d.cooldown_s,
            "until": d.until_unix,
            "resumes": d.resumes,
            "paired": !self.pairing_key.is_empty(),
            "pair_code": self.pair.code,
            "journal_min_chars": self.journal_need,
            "wifi": self.wifi,
            "pull_records": self.pull.as_ref().map(|p| p.len()),
            "encrypted_at_rest": crate::vault::active(),
        })
        .to_string()
    }

    /// The answer every bridge gets (HTTP response body and killjoy_lock.json): the lock state
    /// plus the sealed trade rules, flattened. Compact JSON on purpose: the MQL5 side parses it
    /// with string search. No rulebook = no rule fields = the bridge enforces nothing extra
    /// (and the agent is LOCKED anyway).
    pub fn lock_json(&self) -> String {
        let mut map = match &self.rulebook.sealed {
            Some(sealed) => sealed.rulebook.bridge_fields(&sealed.hash),
            None => serde_json::Map::new(),
        };
        map.insert("locked".into(), self.lock.locked.into());
        map.insert("close_positions".into(), self.lock.close_positions.into());
        map.insert("reasons".into(), self.lock.reasons.clone().into());
        map.insert("day_reset_min".into(), self.day_reset_min.into());
        map.insert("hold_until".into(), self.lock.hold_until_unix.into());
        map.insert("cooldown_until".into(), self.lock.cooldown_until_unix.into());
        map.insert("since".into(), self.lock.since_unix.into());
        // Watchlist for the ticker: the bridge streams bid/ask for these symbols.
        map.insert("wl".into(), self.watchlist.join(",").into());
        map.insert("ts".into(), chrono::Utc::now().timestamp().into());
        serde_json::Value::Object(map).to_string()
    }
}

/// A latched lock (rule breach, third strike or kill switch). Survives restarts. Runs until the
/// next day reset (next week start for `weekly_loss`); the device then still wants its ritual.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hold {
    pub reason: String,
    /// Unix time of the next day reset.
    pub until_unix: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Persisted {
    pub locked: bool,
    pub reasons: Vec<String>,
    pub since_unix: i64,
    pub hold: Option<Hold>,
    pub last_ctr: u64,
    /// Escalation step 2: timed cooldown lock after a repeated trade-rule violation.
    pub cooldown_until_unix: i64,
    pub cooldown_rule: String,
    /// Trading day seen on the last tick; a change closes that day in the tracker.
    pub last_day: String,
}

impl Persisted {
    /// Missing file = fresh install = unlocked. A corrupt file is treated the same but logged;
    /// with require_device the device heartbeat re-establishes the truth within seconds.
    pub fn load(path: &Path) -> Persisted {
        match std::fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                log::error!("state file {} is corrupt ({e}); starting clean", path.display());
                Persisted::default()
            }),
            Err(_) => Persisted::default(),
        }
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self).unwrap_or_default())?;
        std::fs::rename(&tmp, path)
    }
}
