//! The Rulebook: the trader's whole plan as data, sealed at the device, frozen afterwards.
//! Spec: RULEBOOK-SPEC.md. Design: SOFTWARE.md section 11.
//!
//!   * Account rules  - evaluated by the agent (rules.rs); breaking one locks.
//!   * Trade rules    - enforced by the platform bridge (KilljoyBridge.mq5) on every order;
//!                      the agent ships them to the bridge inside the lock JSON.
//!   * Ritual rules   - checklist and A+ confirm, done at the device.
//!   * Escalation     - what the 1st, 2nd, 3rd trade-rule violation of the day costs.
//!
//! Sealing and cooling-off:
//!   * First rulebook: becomes a draft, the device asks for a dial hold, its signed reply seals it.
//!   * Tightening applies at once. Loosening waits for the first day reset that is at least
//!     24 h away. A mixed edit is split: the tighter parts apply now, the whole new rulebook
//!     becomes pending.
//!   * Rule ids are short on purpose: they travel to the device as lock reasons (24 chars).

use crate::rules::parse_hm;
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const RULEBOOK_FILE: &str = "rulebook.json";
pub const MAX_CHECKLIST_ITEMS: usize = 5;
/// Device display line and BLE packet budget.
pub const MAX_CHECKLIST_CHARS: usize = 24;
pub const DAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
pub const STEPS: [&str; 3] = ["warn", "cooldown", "day_lock"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CountMode {
    /// Entries taken today.
    #[default]
    Opened,
    /// Positions closed today.
    Closed,
}

/// "amount" in account currency and/or "pct"; 0 = off. Either one hitting counts.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Limit {
    pub amount: f64,
    pub pct: f64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SessionWindow {
    /// Shown on the device: "LONDON", "NY", "TOKYO", "SYDNEY" or a custom name. Up to 12
    /// ASCII characters. "" = unnamed.
    pub name: String,
    /// IANA time zone the times are in, e.g. "Europe/London", "America/New_York". DST is
    /// handled by the tz database. "" = the PC's local time.
    pub tz: String,
    /// "mon".."sun"; empty = every day.
    pub days: Vec<String>,
    /// "HH:MM" in `tz`. start > end means the window crosses midnight.
    pub start: String,
    pub end: String,
}

/// A user-defined rule. The builder must say which kind it is, in these words:
///   "enforced" - built from catalogue blocks; KILLJOY checks it.
///   "honour"   - free text KILLJOY cannot check ("only trade with the 4h trend"). It becomes
///                a checklist item (when = "session") or a per-trade confirm (when = "trade")
///                at the device and is tracked as confirmed or skipped. Never shown as enforced.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CustomRule {
    /// The user's name for the rule ("No Fridays").
    pub name: String,
    /// "enforced" | "honour"
    pub kind: String,
    /// enforced: the catalogue blocks it is made of, as paths into this rulebook
    /// ("account.windows", "trade.max_risk"). They must exist; the values live there.
    pub uses: Vec<String>,
    /// honour: the text shown on the device, up to 24 ASCII characters.
    pub text: String,
    /// honour: "session" | "trade"
    pub when: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AccountRules {
    pub max_daily_loss: Limit,
    pub max_trades_per_day: u32,
    pub count_mode: CountMode,
    pub max_consecutive_losses: u32,
    pub weekly_loss: Limit,
    /// "Hit your goal, stop."
    pub daily_profit_target: Limit,
    /// Count open P&L toward loss limits and the profit target (how prop firms do it).
    pub include_floating: bool,
    pub day_reset: String,
    pub week_start: String,
    /// Allowed trading windows. Empty = no window rule. Outside every window = locked.
    pub windows: Vec<SessionWindow>,
    /// "HH:MM" or "" = off. From this time until the day reset: no new entries.
    pub flat_time: String,
    /// Opt-in: also close what is still open at flat time.
    pub flat_time_auto_close: bool,
}

impl Default for AccountRules {
    fn default() -> Self {
        Self {
            max_daily_loss: Limit::default(),
            max_trades_per_day: 0,
            count_mode: CountMode::Opened,
            max_consecutive_losses: 0,
            weekly_loss: Limit::default(),
            daily_profit_target: Limit::default(),
            include_floating: true,
            day_reset: "00:00".to_string(),
            week_start: "mon".to_string(),
            windows: Vec::new(),
            flat_time: String::new(),
            flat_time_auto_close: false,
        }
    }
}

// Every trade rule carries `auto_close` (opt-in, recorded at onboarding):
//   false = cancel pending orders and close only brand-new entries (younger than 5 s); anything
//           found later is logged and escalated, not closed
//   true  = also close an older position that breaks the rule
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SymbolsRule {
    pub enabled: bool,
    pub symbols: Vec<String>,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RiskRule {
    /// Max risk per trade as % of balance, from SL distance and lot size. 0 = off.
    pub pct: f64,
    /// Max risk per trade in account currency. 0 = off.
    pub amount: f64,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LotsRule {
    pub lots: f64,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SlRule {
    pub enabled: bool,
    pub grace_s: u32,
    pub auto_close: bool,
}

impl Default for SlRule {
    fn default() -> Self {
        Self { enabled: false, grace_s: 30, auto_close: false }
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RrRule {
    /// Minimum reward:risk when a TP is set. 0 = off.
    pub ratio: f64,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CountRule {
    pub count: u32,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct FlagRule {
    pub enabled: bool,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CooldownRule {
    pub minutes: u32,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct NewsRule {
    pub before_min: u32,
    pub after_min: u32,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TradeRules {
    pub allowed_symbols: SymbolsRule,
    pub max_risk: RiskRule,
    pub max_lots: LotsRule,
    pub sl_required: SlRule,
    pub min_rr: RrRule,
    pub max_open_positions: CountRule,
    pub no_add_to_loser: FlagRule,
    pub cooldown_after_loss: CooldownRule,
    pub news_blackout: NewsRule,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RitualRules {
    /// Up to 5 items, 24 characters each. All must be confirmed on the dial before ARM.
    pub checklist: Vec<String>,
    /// Per-trade "A+ setup?" confirm on the device.
    pub a_plus_confirm: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Escalation {
    /// What the 1st, 2nd, 3rd... trade-rule violation of the day costs. The last entry repeats.
    pub steps: Vec<String>,
    pub cooldown_min: u32,
}

impl Default for Escalation {
    fn default() -> Self {
        Self { steps: STEPS.iter().map(|s| s.to_string()).collect(), cooldown_min: 15 }
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Rulebook {
    pub version: u32,
    /// Free text, e.g. "FTMO 100k" or the preset it started from. Not part of any rule.
    pub name: String,
    pub account: AccountRules,
    pub trade: TradeRules,
    pub ritual: RitualRules,
    pub escalation: Escalation,
    /// User-defined rules: labelled catalogue blocks ("enforced") and honour rules.
    pub custom: Vec<CustomRule>,
}

pub const MAX_TRADE_HONOUR: usize = 3;
pub const MAX_WINDOW_NAME_CHARS: usize = 12;

fn check_limit(what: &str, l: &Limit) -> Result<()> {
    ensure!(l.amount.is_finite() && l.amount >= 0.0, "{what}.amount must be >= 0");
    ensure!(l.pct.is_finite() && (0.0..=100.0).contains(&l.pct), "{what}.pct must be 0..100");
    Ok(())
}

fn check_num(what: &str, v: f64) -> Result<()> {
    ensure!(v.is_finite() && v >= 0.0, "{what} must be >= 0");
    Ok(())
}

impl Rulebook {
    pub fn validate(&self) -> Result<()> {
        let a = &self.account;
        check_limit("account.max_daily_loss", &a.max_daily_loss)?;
        check_limit("account.weekly_loss", &a.weekly_loss)?;
        check_limit("account.daily_profit_target", &a.daily_profit_target)?;
        parse_hm(&a.day_reset).context("account.day_reset")?;
        ensure!(DAYS.contains(&a.week_start.as_str()), "account.week_start must be mon..sun");
        if !a.flat_time.is_empty() {
            parse_hm(&a.flat_time).context("account.flat_time")?;
        }
        for (i, w) in a.windows.iter().enumerate() {
            parse_hm(&w.start).with_context(|| format!("account.windows[{i}].start"))?;
            parse_hm(&w.end).with_context(|| format!("account.windows[{i}].end"))?;
            ensure!(w.start != w.end, "account.windows[{i}] is empty");
            ensure!(
                w.name.is_ascii() && w.name.chars().count() <= MAX_WINDOW_NAME_CHARS,
                "account.windows[{i}].name: up to {MAX_WINDOW_NAME_CHARS} ASCII characters"
            );
            if !w.tz.is_empty() {
                ensure!(w.tz.parse::<chrono_tz::Tz>().is_ok(), "account.windows[{i}].tz: unknown time zone '{}'", w.tz);
            }
            for d in &w.days {
                ensure!(DAYS.contains(&d.as_str()), "account.windows[{i}].days: unknown day '{d}'");
            }
        }

        let t = &self.trade;
        if t.allowed_symbols.enabled {
            ensure!(!t.allowed_symbols.symbols.is_empty(), "trade.allowed_symbols is on but the list is empty");
        }
        for s in &t.allowed_symbols.symbols {
            ensure!(
                !s.is_empty() && s.len() <= 32 && !s.contains([',', '"', '\\', ' ']),
                "trade.allowed_symbols: bad symbol '{s}'"
            );
        }
        check_num("trade.max_risk.amount", t.max_risk.amount)?;
        ensure!(t.max_risk.pct.is_finite() && (0.0..=100.0).contains(&t.max_risk.pct), "trade.max_risk.pct must be 0..100");
        check_num("trade.max_lots.lots", t.max_lots.lots)?;
        check_num("trade.min_rr.ratio", t.min_rr.ratio)?;
        ensure!(t.sl_required.grace_s <= 300, "trade.sl_required.grace_s must be <= 300");
        ensure!(t.cooldown_after_loss.minutes <= 24 * 60, "trade.cooldown_after_loss.minutes too large");
        ensure!(t.news_blackout.before_min <= 240 && t.news_blackout.after_min <= 240, "trade.news_blackout: max 240 min");

        let c = &self.ritual.checklist;
        ensure!(c.len() <= MAX_CHECKLIST_ITEMS, "ritual.checklist: at most {MAX_CHECKLIST_ITEMS} items");
        for item in c {
            let n = item.chars().count();
            ensure!(n >= 1 && n <= MAX_CHECKLIST_CHARS, "ritual.checklist: '{item}' must be 1..{MAX_CHECKLIST_CHARS} characters");
            ensure!(item.is_ascii(), "ritual.checklist: '{item}' must be plain ASCII (device font)");
        }

        // Custom rules. Session honour rules share the device's 5 checklist slots.
        let as_value = serde_json::to_value(self)?;
        for (i, r) in self.custom.iter().enumerate() {
            match r.kind.as_str() {
                "enforced" => {
                    ensure!(!r.uses.is_empty(), "custom[{i}] '{}': an enforced rule needs at least one catalogue block", r.name);
                    for path in &r.uses {
                        let ptr = format!("/{}", path.replace('.', "/"));
                        ensure!(
                            (path.starts_with("account.") || path.starts_with("trade.")) && as_value.pointer(&ptr).is_some(),
                            "custom[{i}] '{}': '{path}' is not a catalogue block, so it cannot be enforced",
                            r.name
                        );
                    }
                }
                "honour" => {
                    let n = r.text.chars().count();
                    ensure!(n >= 1 && n <= MAX_CHECKLIST_CHARS && r.text.is_ascii(), "custom[{i}]: honour text must be 1..{MAX_CHECKLIST_CHARS} ASCII characters");
                    ensure!(r.when == "session" || r.when == "trade", "custom[{i}].when must be session | trade");
                }
                other => anyhow::bail!("custom[{i}].kind must be enforced | honour, not '{other}'"),
            }
        }
        ensure!(
            c.len() + self.honour("session").len() <= MAX_CHECKLIST_ITEMS,
            "checklist plus session honour rules: at most {MAX_CHECKLIST_ITEMS} items in total"
        );
        ensure!(self.honour("trade").len() <= MAX_TRADE_HONOUR, "at most {MAX_TRADE_HONOUR} per-trade honour rules");

        let e = &self.escalation;
        ensure!((1..=5).contains(&e.steps.len()), "escalation.steps: 1..5 entries");
        for s in &e.steps {
            ensure!(STEPS.contains(&s.as_str()), "escalation.steps: unknown step '{s}' (warn | cooldown | day_lock)");
        }
        ensure!((1..=240).contains(&e.cooldown_min), "escalation.cooldown_min must be 1..240");
        Ok(())
    }

    /// Honour rule texts of one kind ("session" | "trade"), in order.
    pub fn honour(&self, when: &str) -> Vec<&str> {
        self.custom.iter().filter(|r| r.kind == "honour" && r.when == when).map(|r| r.text.as_str()).collect()
    }

    /// Short fingerprint shown on the device at sealing and carried in heartbeats.
    pub fn hash(&self) -> String {
        // Struct serialisation is field-ordered, so this is stable for equal rulebooks.
        let canonical = serde_json::to_vec(self).unwrap_or_default();
        hex::encode(&Sha256::digest(&canonical)[..4])
    }

    /// Number of rules that are switched on (shown on the device: "SEAL 11 RULES").
    pub fn active_rules(&self) -> u32 {
        let a = &self.account;
        let t = &self.trade;
        let on = |l: &Limit| l.amount > 0.0 || l.pct > 0.0;
        [
            on(&a.max_daily_loss),
            a.max_trades_per_day > 0,
            a.max_consecutive_losses > 0,
            on(&a.weekly_loss),
            on(&a.daily_profit_target),
            !a.windows.is_empty(),
            !a.flat_time.is_empty(),
            !self.honour("session").is_empty() || !self.honour("trade").is_empty(),
            t.allowed_symbols.enabled,
            t.max_risk.pct > 0.0 || t.max_risk.amount > 0.0,
            t.max_lots.lots > 0.0,
            t.sl_required.enabled,
            t.min_rr.ratio > 0.0,
            t.max_open_positions.count > 0,
            t.no_add_to_loser.enabled,
            t.cooldown_after_loss.minutes > 0,
            t.news_blackout.before_min > 0 || t.news_blackout.after_min > 0,
            !self.ritual.checklist.is_empty(),
            self.ritual.a_plus_confirm,
        ]
        .iter()
        .filter(|x| **x)
        .count() as u32
    }

    /// Trade rules flattened for the bridge EA, which parses JSON by string search.
    /// Keys are short, values are numbers / booleans / one comma list. See SOFTWARE.md 11.7.
    pub fn bridge_fields(&self, hash: &str) -> serde_json::Map<String, Value> {
        let t = &self.trade;
        let mut auto: Vec<&str> = Vec::new();
        for (on, id) in [
            (t.allowed_symbols.auto_close, "symbol"),
            (t.max_risk.auto_close, "risk"),
            (t.max_lots.auto_close, "lots"),
            (t.sl_required.auto_close, "no_sl"),
            (t.min_rr.auto_close, "rr"),
            (t.max_open_positions.auto_close, "max_pos"),
            (t.no_add_to_loser.auto_close, "add_loser"),
            (t.cooldown_after_loss.auto_close, "cooldown"),
            (t.news_blackout.auto_close, "news"),
        ] {
            if on {
                auto.push(id);
            }
        }
        let symbols = if t.allowed_symbols.enabled { t.allowed_symbols.symbols.join(",").to_uppercase() } else { String::new() };
        let week_dow = DAYS.iter().position(|d| *d == self.account.week_start).map_or(1, |i| (i + 1) % 7);
        let v = serde_json::json!({
            "rb": hash,
            "sym": symbols,
            "risk_pct": t.max_risk.pct,
            "risk_amt": t.max_risk.amount,
            "max_lots": t.max_lots.lots,
            "sl_req": t.sl_required.enabled,
            "sl_grace": t.sl_required.grace_s,
            "min_rr": t.min_rr.ratio,
            "max_pos": t.max_open_positions.count,
            "no_add": t.no_add_to_loser.enabled,
            "cd_min": t.cooldown_after_loss.minutes,
            "news_b": t.news_blackout.before_min,
            "news_a": t.news_blackout.after_min,
            "ac": auto.join(","),
            "week_dow": week_dow,   // 0 = Sunday, MQL5 convention
        });
        match v {
            Value::Object(m) => m,
            _ => serde_json::Map::new(),
        }
    }
}

// ------------------------------------------------------------------------------------------
// Tighter or looser?
// ------------------------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum Kind {
    /// A cap: lower is stricter, 0 = off.
    Max,
    /// A floor / duration: higher is stricter, 0 = off.
    Min,
    /// On is stricter.
    Flag,
    /// Plain number, lower is stricter, 0 is the strictest (grace period).
    Lower,
}

const FIELDS: &[(&str, Kind)] = &[
    ("/account/max_daily_loss/amount", Kind::Max),
    ("/account/max_daily_loss/pct", Kind::Max),
    ("/account/max_trades_per_day", Kind::Max),
    ("/account/max_consecutive_losses", Kind::Max),
    ("/account/weekly_loss/amount", Kind::Max),
    ("/account/weekly_loss/pct", Kind::Max),
    ("/account/daily_profit_target/amount", Kind::Max),
    ("/account/daily_profit_target/pct", Kind::Max),
    ("/account/include_floating", Kind::Flag),
    ("/account/flat_time_auto_close", Kind::Flag),
    ("/trade/allowed_symbols/enabled", Kind::Flag),
    ("/trade/allowed_symbols/auto_close", Kind::Flag),
    ("/trade/max_risk/pct", Kind::Max),
    ("/trade/max_risk/amount", Kind::Max),
    ("/trade/max_risk/auto_close", Kind::Flag),
    ("/trade/max_lots/lots", Kind::Max),
    ("/trade/max_lots/auto_close", Kind::Flag),
    ("/trade/sl_required/enabled", Kind::Flag),
    ("/trade/sl_required/grace_s", Kind::Lower),
    ("/trade/sl_required/auto_close", Kind::Flag),
    ("/trade/min_rr/ratio", Kind::Min),
    ("/trade/min_rr/auto_close", Kind::Flag),
    ("/trade/max_open_positions/count", Kind::Max),
    ("/trade/max_open_positions/auto_close", Kind::Flag),
    ("/trade/no_add_to_loser/enabled", Kind::Flag),
    ("/trade/no_add_to_loser/auto_close", Kind::Flag),
    ("/trade/cooldown_after_loss/minutes", Kind::Min),
    ("/trade/cooldown_after_loss/auto_close", Kind::Flag),
    ("/trade/news_blackout/before_min", Kind::Min),
    ("/trade/news_blackout/after_min", Kind::Min),
    ("/trade/news_blackout/auto_close", Kind::Flag),
    ("/ritual/a_plus_confirm", Kind::Flag),
    ("/escalation/cooldown_min", Kind::Min),
];

#[derive(Debug, Clone, Copy, PartialEq)]
enum Dir {
    Same,
    Tighter,
    Looser,
}

fn dir_from(tighter: bool, looser: bool) -> Dir {
    if tighter {
        Dir::Tighter
    } else if looser {
        Dir::Looser
    } else {
        Dir::Same
    }
}

fn compare_number(kind: Kind, old: f64, new: f64) -> Dir {
    match kind {
        Kind::Max => dir_from(new > 0.0 && (old == 0.0 || new < old), old > 0.0 && (new == 0.0 || new > old)),
        Kind::Min => dir_from(new > old, new < old),
        Kind::Lower => dir_from(new < old, new > old),
        Kind::Flag => Dir::Same,
    }
}

fn day_set(w: &SessionWindow) -> Vec<&str> {
    if w.days.is_empty() {
        DAYS.to_vec()
    } else {
        w.days.iter().map(String::as_str).collect()
    }
}

/// Is `inner` entirely inside `outer`? Windows crossing midnight are only "inside" an identical one.
fn window_inside(inner: &SessionWindow, outer: &SessionWindow) -> bool {
    // The name is a label, not a rule.
    if (&inner.tz, &inner.days, &inner.start, &inner.end) == (&outer.tz, &outer.days, &outer.start, &outer.end) {
        return true;
    }
    let (Ok(is), Ok(ie), Ok(os), Ok(oe)) =
        (parse_hm(&inner.start), parse_hm(&inner.end), parse_hm(&outer.start), parse_hm(&outer.end))
    else {
        return false;
    };
    if is > ie || os > oe {
        return false;
    }
    if inner.tz != outer.tz {
        return false; // a window moved to another time zone is a different window
    }
    let outer_days = day_set(outer);
    is >= os && ie <= oe && day_set(inner).iter().all(|d| outer_days.contains(d))
}

fn compare_windows(old: &[SessionWindow], new: &[SessionWindow]) -> Dir {
    if old == new {
        Dir::Same
    } else if old.is_empty() {
        Dir::Tighter
    } else if new.is_empty() {
        Dir::Looser
    } else if new.iter().all(|n| old.iter().any(|o| window_inside(n, o))) {
        Dir::Tighter
    } else {
        Dir::Looser
    }
}

fn compare_flat_time(old: &str, new: &str) -> Dir {
    match (parse_hm(old).ok(), parse_hm(new).ok()) {
        (None, None) => Dir::Same,
        (None, Some(_)) => Dir::Tighter,
        (Some(_), None) => Dir::Looser,
        (Some(o), Some(n)) => dir_from(n < o, n > o),
    }
}

fn severity(step: &str) -> usize {
    STEPS.iter().position(|s| *s == step).unwrap_or(0)
}

fn compare_steps(old: &[String], new: &[String]) -> Dir {
    if old == new || old.is_empty() || new.is_empty() {
        return Dir::Same;
    }
    let at = |v: &[String], i: usize| severity(&v[i.min(v.len() - 1)]);
    let n = old.len().max(new.len());
    let harsher = (0..n).any(|i| at(new, i) > at(old, i));
    let softer = (0..n).any(|i| at(new, i) < at(old, i));
    // Softer anywhere counts as loosening, even if another strike got harsher.
    dir_from(harsher && !softer, softer)
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Diff {
    pub tightened: Vec<String>,
    pub loosened: Vec<String>,
}

fn set(target: &mut Value, source: &Value, ptr: &str) {
    if let (Some(slot), Some(v)) = (target.pointer_mut(ptr), source.pointer(ptr)) {
        *slot = v.clone();
    }
}

/// Compare two rulebooks. Returns what got tighter / looser and `merged`: the old rulebook with
/// every tightening from the new one applied (that part may take effect immediately).
pub fn compare(old: &Rulebook, new: &Rulebook) -> Result<(Diff, Rulebook)> {
    let o = serde_json::to_value(old)?;
    let n = serde_json::to_value(new)?;
    let mut merged = o.clone();
    let mut diff = Diff::default();

    let mut note = |dir: Dir, ptr: &str, merged: &mut Value| {
        let name = ptr.trim_start_matches('/').replace('/', ".");
        match dir {
            Dir::Tighter => {
                set(merged, &n, ptr);
                diff.tightened.push(name);
            }
            Dir::Looser => diff.loosened.push(name),
            Dir::Same => {}
        }
    };

    for (ptr, kind) in FIELDS {
        let dir = match kind {
            Kind::Flag => {
                let a = o.pointer(ptr).and_then(Value::as_bool).unwrap_or(false);
                let b = n.pointer(ptr).and_then(Value::as_bool).unwrap_or(false);
                dir_from(!a && b, a && !b)
            }
            _ => {
                let a = o.pointer(ptr).and_then(Value::as_f64).unwrap_or(0.0);
                let b = n.pointer(ptr).and_then(Value::as_f64).unwrap_or(0.0);
                compare_number(*kind, a, b)
            }
        };
        note(dir, ptr, &mut merged);
    }

    // Symbol list: fewer symbols is tighter; any new symbol is looser.
    let (os, ns) = (&old.trade.allowed_symbols, &new.trade.allowed_symbols);
    let up = |v: &Vec<String>| v.iter().map(|s| s.to_uppercase()).collect::<Vec<_>>();
    let (ol, nl) = (up(&os.symbols), up(&ns.symbols));
    let symbols_dir = if !ns.enabled {
        Dir::Same // switching the rule off is already counted by its `enabled` flag
    } else if !os.enabled {
        Dir::Tighter
    } else {
        let subset = nl.iter().all(|s| ol.contains(s));
        let same = subset && ol.iter().all(|s| nl.contains(s));
        dir_from(subset && !same, !subset)
    };
    note(symbols_dir, "/trade/allowed_symbols/symbols", &mut merged);

    note(compare_windows(&old.account.windows, &new.account.windows), "/account/windows", &mut merged);
    note(compare_flat_time(&old.account.flat_time, &new.account.flat_time), "/account/flat_time", &mut merged);

    // Checklist: adding items is tighter; removing or rewording one is looser.
    let (oc, nc) = (&old.ritual.checklist, &new.ritual.checklist);
    let keeps_all = oc.iter().all(|i| nc.contains(i));
    note(dir_from(keeps_all && nc.len() > oc.len(), !keeps_all), "/ritual/checklist", &mut merged);

    note(compare_steps(&old.escalation.steps, &new.escalation.steps), "/escalation/steps", &mut merged);

    // Custom rules: honour rules behave like checklist items (adding is tighter, removing or
    // rewording is looser). "Enforced" entries are labels over catalogue blocks whose values
    // are compared above, so the labels themselves are free to change.
    let honour = |rb: &Rulebook| -> Vec<(String, String)> {
        rb.custom.iter().filter(|r| r.kind == "honour").map(|r| (r.when.clone(), r.text.clone())).collect()
    };
    let (oh, nh) = (honour(old), honour(new));
    let keeps_honour = oh.iter().all(|h| nh.contains(h));
    let honour_dir = dir_from(keeps_honour && nh.len() > oh.len(), !keeps_honour);
    note(honour_dir, "/custom", &mut merged);
    let labels_only = honour_dir == Dir::Same;

    // Structural settings change what "a day" or "a trade" means; never apply them instantly.
    let a = (&old.account, &new.account);
    if a.0.day_reset != a.1.day_reset {
        diff.loosened.push("account.day_reset".to_string());
    }
    if a.0.week_start != a.1.week_start {
        diff.loosened.push("account.week_start".to_string());
    }
    if a.0.count_mode != a.1.count_mode {
        diff.loosened.push("account.count_mode".to_string());
    }

    let mut merged: Rulebook = serde_json::from_value(merged).context("merging rulebooks")?;
    if labels_only {
        merged.custom = new.custom.clone();
    }
    if compare_windows(&old.account.windows, &new.account.windows) == Dir::Same {
        merged.account.windows = new.account.windows.clone(); // renaming a session is free
    }
    merged.name = new.name.clone();
    merged.version = new.version;
    Ok((diff, merged))
}

// ------------------------------------------------------------------------------------------
// Sealed store
// ------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sealed {
    pub rulebook: Rulebook,
    pub hash: String,
    pub sealed_unix: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Pending {
    pub rulebook: Rulebook,
    pub hash: String,
    pub requested_unix: i64,
    pub effective_unix: i64,
    pub loosened: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum Outcome {
    /// First rulebook: waiting for the dial hold at the device.
    NeedsSeal { hash: String, rules: u32 },
    /// Only tightening (or nothing but the name changed): in force now.
    Applied { hash: String, tightened: Vec<String> },
    /// Contains loosening: in force at `effective_unix`. Tighter parts are in force now.
    Pending { hash: String, effective_unix: i64, tightened: Vec<String>, loosened: Vec<String> },
    Unchanged,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Store {
    /// The rulebook in force.
    pub sealed: Option<Sealed>,
    /// First rulebook, submitted but not yet confirmed at the device.
    pub draft: Option<Sealed>,
    /// A loosening waiting out its cooling-off period.
    pub pending: Option<Pending>,
    #[serde(skip)]
    path: PathBuf,
}

impl Store {
    pub fn load(data_dir: &Path) -> Store {
        let path = data_dir.join(RULEBOOK_FILE);
        let mut store: Store = match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                // A corrupt store means "no rulebook", which the agent treats as LOCKED.
                log::error!("{} is corrupt ({e}); no rulebook in force", path.display());
                Store::default()
            }),
            Err(_) => Store::default(),
        };
        store.path = path;
        store
    }

    fn save(&self) {
        let write = || -> std::io::Result<()> {
            if let Some(dir) = self.path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = self.path.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec_pretty(self).unwrap_or_default())?;
            std::fs::rename(&tmp, &self.path)
        };
        if let Err(e) = write() {
            log::error!("cannot save {}: {e}", self.path.display());
        }
    }

    pub fn active(&self) -> Option<&Rulebook> {
        self.sealed.as_ref().map(|s| &s.rulebook)
    }

    pub fn active_hash(&self) -> &str {
        self.sealed.as_ref().map_or("", |s| s.hash.as_str())
    }

    /// A new or edited rulebook from the wizard. `effective_unix` is when a loosening may take
    /// effect (the caller knows the day reset): first reset at least 24 h from now.
    pub fn submit(&mut self, rulebook: Rulebook, now_unix: i64, effective_unix: i64) -> Result<Outcome> {
        rulebook.validate()?;
        let hash = rulebook.hash();

        let Some(current) = self.sealed.clone() else {
            let rules = rulebook.active_rules();
            self.draft = Some(Sealed { rulebook, hash: hash.clone(), sealed_unix: 0 });
            self.save();
            return Ok(Outcome::NeedsSeal { hash, rules });
        };

        let (diff, merged) = compare(&current.rulebook, &rulebook)?;
        if diff.tightened.is_empty() && diff.loosened.is_empty() {
            if merged == current.rulebook && self.pending.is_none() {
                return Ok(Outcome::Unchanged);
            }
            // Only the name changed, or the user reverted a pending loosening.
        }
        merged.validate().context("merged rulebook")?;
        let merged_hash = merged.hash();
        self.sealed = Some(Sealed { rulebook: merged, hash: merged_hash.clone(), sealed_unix: current.sealed_unix });

        let outcome = if diff.loosened.is_empty() {
            self.pending = None;
            Outcome::Applied { hash: merged_hash, tightened: diff.tightened }
        } else {
            self.pending = Some(Pending {
                rulebook,
                hash: hash.clone(),
                requested_unix: now_unix,
                effective_unix,
                loosened: diff.loosened.clone(),
            });
            Outcome::Pending { hash, effective_unix, tightened: diff.tightened, loosened: diff.loosened }
        };
        self.save();
        Ok(outcome)
    }

    /// The device confirmed the dial hold for this hash.
    pub fn confirm_seal(&mut self, hash: &str, now_unix: i64) -> bool {
        match self.draft.take() {
            Some(mut d) if d.hash == hash => {
                d.sealed_unix = now_unix;
                self.sealed = Some(d);
                self.save();
                true
            }
            other => {
                self.draft = other;
                false
            }
        }
    }

    pub fn cancel_pending(&mut self) -> bool {
        let had = self.pending.take().is_some();
        if had {
            self.save();
        }
        had
    }

    /// Call every tick. Returns the pending change when its cooling-off has just ended.
    pub fn apply_due(&mut self, now_unix: i64) -> Option<Pending> {
        if self.pending.as_ref().map_or(true, |p| now_unix < p.effective_unix) {
            return None;
        }
        let p = self.pending.take()?;
        let sealed_unix = self.sealed.as_ref().map_or(now_unix, |s| s.sealed_unix);
        self.sealed = Some(Sealed { rulebook: p.rulebook.clone(), hash: p.hash.clone(), sealed_unix });
        self.save();
        Some(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Rulebook {
        let mut rb = Rulebook::default();
        rb.account.max_daily_loss.amount = 200.0;
        rb.account.max_trades_per_day = 5;
        rb.trade.max_risk.pct = 1.0;
        rb.trade.min_rr.ratio = 1.5;
        rb.trade.allowed_symbols = SymbolsRule { enabled: true, symbols: vec!["EURUSD".into(), "XAUUSD".into()], auto_close: false };
        rb.ritual.checklist = vec!["bias marked".into()];
        rb
    }

    fn store() -> Store {
        let dir = std::env::temp_dir().join(format!("killjoy-rb-test-{}-{:x}", std::process::id(), rand::random::<u32>()));
        Store::load(&dir)
    }

    #[test]
    fn default_and_base_validate() {
        Rulebook::default().validate().unwrap();
        base().validate().unwrap();
    }

    #[test]
    fn validation_rejects_bad_input() {
        let mut rb = base();
        rb.ritual.checklist = vec!["x".repeat(25)];
        assert!(rb.validate().is_err());
        let mut rb = base();
        rb.escalation.steps = vec!["ban".into()];
        assert!(rb.validate().is_err());
        let mut rb = base();
        rb.account.windows = vec![SessionWindow { start: "8".into(), end: "11:00".into(), ..Default::default() }];
        assert!(rb.validate().is_err());
        let mut rb = base();
        rb.account.windows = vec![SessionWindow { tz: "Europe/Atlantis".into(), start: "08:00".into(), end: "11:00".into(), ..Default::default() }];
        assert!(rb.validate().is_err());
        let mut rb = base();
        rb.custom = vec![CustomRule { name: "x".into(), kind: "enforced".into(), uses: vec!["ritual.checklist".into()], ..Default::default() }];
        assert!(rb.validate().is_err()); // not a catalogue block: cannot be called enforced
        let mut rb = base();
        rb.custom = vec![CustomRule { name: "trend".into(), kind: "honour".into(), text: "with the 4h trend".into(), when: "always".into(), ..Default::default() }];
        assert!(rb.validate().is_err());
    }

    #[test]
    fn hash_is_stable_and_sensitive() {
        assert_eq!(base().hash(), base().hash());
        assert_eq!(base().hash().len(), 8);
        let mut other = base();
        other.account.max_trades_per_day = 6;
        assert_ne!(base().hash(), other.hash());
    }

    #[test]
    fn tighter_and_looser_are_told_apart() {
        let mut new = base();
        new.account.max_daily_loss.amount = 150.0; // tighter
        new.account.max_trades_per_day = 8; // looser
        new.trade.min_rr.ratio = 2.0; // tighter
        new.trade.allowed_symbols.symbols.push("NAS100".into()); // looser
        new.trade.sl_required.enabled = true; // tighter
        let (diff, merged) = compare(&base(), &new).unwrap();
        assert_eq!(diff.tightened, vec!["account.max_daily_loss.amount", "trade.sl_required.enabled", "trade.min_rr.ratio"]);
        assert_eq!(diff.loosened, vec!["account.max_trades_per_day", "trade.allowed_symbols.symbols"]);
        // merged = old + only the tightenings
        assert_eq!(merged.account.max_daily_loss.amount, 150.0);
        assert_eq!(merged.account.max_trades_per_day, 5);
        assert_eq!(merged.trade.min_rr.ratio, 2.0);
        assert_eq!(merged.trade.allowed_symbols.symbols.len(), 2);
        assert!(merged.trade.sl_required.enabled);
    }

    #[test]
    fn switching_a_cap_off_is_loosening_and_on_is_tightening() {
        let mut new = base();
        new.account.max_daily_loss.amount = 0.0;
        new.account.weekly_loss.amount = 500.0;
        let (diff, _) = compare(&base(), &new).unwrap();
        assert_eq!(diff.loosened, vec!["account.max_daily_loss.amount"]);
        assert_eq!(diff.tightened, vec!["account.weekly_loss.amount"]);
    }

    #[test]
    fn windows_flat_time_checklist_and_steps() {
        let w = |s: &str, e: &str| SessionWindow { days: vec!["mon".into()], start: s.into(), end: e.into(), ..Default::default() };
        let london = SessionWindow { name: "LONDON".into(), tz: "Europe/London".into(), start: "08:00".into(), end: "16:30".into(), ..Default::default() };
        let mut shorter = london.clone();
        shorter.end = "12:00".into();
        let mut renamed = london.clone();
        renamed.name = "LDN".into();
        let mut moved = london.clone();
        moved.tz = "America/New_York".into();
        assert_eq!(compare_windows(&[london.clone()], &[shorter]), Dir::Tighter);
        assert_eq!(compare_windows(&[london.clone()], &[renamed]), Dir::Tighter); // contained; treated as no loosening
        assert_eq!(compare_windows(&[london.clone()], &[moved]), Dir::Looser);
        // adding a second session allows more trading time: loosening
        assert_eq!(compare_windows(&[london.clone()], &[london.clone(), w("13:00", "17:00")]), Dir::Looser);
        assert_eq!(compare_windows(&[w("08:00", "12:00")], &[w("09:00", "11:00")]), Dir::Tighter);
        assert_eq!(compare_windows(&[w("08:00", "12:00")], &[w("08:00", "13:00")]), Dir::Looser);
        assert_eq!(compare_windows(&[], &[w("08:00", "12:00")]), Dir::Tighter);
        assert_eq!(compare_flat_time("16:45", "16:00"), Dir::Tighter);
        assert_eq!(compare_flat_time("16:45", ""), Dir::Looser);
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(compare_steps(&s(&["warn", "cooldown", "day_lock"]), &s(&["warn", "day_lock"])), Dir::Tighter);
        assert_eq!(compare_steps(&s(&["warn", "cooldown", "day_lock"]), &s(&["warn", "warn", "day_lock"])), Dir::Looser);

        let mut new = base();
        new.ritual.checklist = vec!["bias marked".into(), "news checked".into()];
        assert_eq!(compare(&base(), &new).unwrap().0.tightened, vec!["ritual.checklist"]);
        new.ritual.checklist = vec!["news checked".into()];
        assert_eq!(compare(&base(), &new).unwrap().0.loosened, vec!["ritual.checklist"]);
    }

    #[test]
    fn honour_rules_and_custom_labels() {
        let honour = |text: &str, when: &str| CustomRule { name: text.into(), kind: "honour".into(), text: text.into(), when: when.into(), ..Default::default() };
        let mut new = base();
        new.custom = vec![
            honour("with the 4h trend", "trade"),
            CustomRule { name: "My risk cap".into(), kind: "enforced".into(), uses: vec!["trade.max_risk".into()], ..Default::default() },
        ];
        new.validate().unwrap();
        assert_eq!(new.honour("trade"), vec!["with the 4h trend"]);
        // adding an honour rule tightens; dropping it loosens; an enforced label alone is free
        assert_eq!(compare(&base(), &new).unwrap().0.tightened, vec!["custom"]);
        assert_eq!(compare(&new, &base()).unwrap().0.loosened, vec!["custom"]);
        let mut label = base();
        label.custom = vec![new.custom[1].clone()];
        let (diff, merged) = compare(&base(), &label).unwrap();
        assert!(diff.tightened.is_empty() && diff.loosened.is_empty());
        assert_eq!(merged.custom.len(), 1);
        // 5 checklist slots are shared with session honour rules
        let mut full = base();
        full.ritual.checklist = (0..5).map(|i| format!("item {i}")).collect();
        full.custom = vec![honour("no trading when angry", "session")];
        assert!(full.validate().is_err());
    }

    #[test]
    fn first_rulebook_needs_the_device() {
        let mut st = store();
        let out = st.submit(base(), 1000, 0).unwrap();
        let hash = base().hash();
        assert!(matches!(out, Outcome::NeedsSeal { .. }));
        assert!(st.active().is_none());
        assert!(!st.confirm_seal("deadbeef", 1001));
        assert!(st.confirm_seal(&hash, 1001));
        assert_eq!(st.active_hash(), hash);
    }

    #[test]
    fn tightening_is_immediate_loosening_waits() {
        let mut st = store();
        st.submit(base(), 1000, 0).unwrap();
        st.confirm_seal(&base().hash(), 1001);

        let mut tighter = base();
        tighter.account.max_trades_per_day = 3;
        assert!(matches!(st.submit(tighter.clone(), 2000, 90_000).unwrap(), Outcome::Applied { .. }));
        assert_eq!(st.active().unwrap().account.max_trades_per_day, 3);

        let mut mixed = tighter.clone();
        mixed.account.max_trades_per_day = 10; // looser
        mixed.account.max_daily_loss.amount = 100.0; // tighter
        assert!(matches!(st.submit(mixed, 3000, 90_000).unwrap(), Outcome::Pending { .. }));
        // tighter half is in force now, looser half is not
        assert_eq!(st.active().unwrap().account.max_daily_loss.amount, 100.0);
        assert_eq!(st.active().unwrap().account.max_trades_per_day, 3);
        assert!(st.apply_due(89_999).is_none());
        assert!(st.apply_due(90_000).is_some());
        assert_eq!(st.active().unwrap().account.max_trades_per_day, 10);
        assert!(st.pending.is_none());
    }
}
