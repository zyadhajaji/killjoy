//! Local bridges: platform plugins report stats and learn the lock state here, and the tray UI
//! drives pairing and the journal through the same loopback server.
//!
//!   HTTP  POST /v1/report   AccountStats JSON (+ "token")      -> lock JSON      (EA, cBot, ...)
//!         GET  /v1/state                                        -> lock JSON
//!         GET  /v1/device                                       -> device view    (tray UI)
//!         GET  /v1/events                                       -> recent events  (tray UI, partner sync)
//!         POST /v1/journal  {"token":"..","text":".."}          -> forwards the journal text to the device
//!         POST /v1/pair     {"token":".."}                      -> starts pairing (device must be IDLE)
//!         GET  /v1/rulebook                                     -> sealed / draft / pending rulebook
//!         POST /v1/rulebook {"token":"..","rulebook":{..}}      -> seal, tighten now, or queue a loosening
//!         POST /v1/rulebook/cancel {"token":".."}               -> drop a pending loosening
//!         GET  /v1/accounts                                     -> today's numbers per platform account (app)
//!         GET  /v1/edition                                      -> "free" | "full" and its limits (app)
//!         GET  /v1/stats                                        -> tracker: score, streak, good trades, cost of breaking rules
//!         GET  /v1/export?fmt=csv|xlsx|json                     -> the user's data as a file (token header)
//!         POST /v1/pull     {"token":".."}                      -> "pull from device": start the USB log transfer
//!         POST /v1/quotes   {"token","q":[{s,b,a,d,c}],"news"}  -> watchlist frame from a bridge (about 2 Hz)
//!         POST /v1/wifi     {"token","ssid","password"}         -> Wi-Fi credentials to the device, once, not stored
//!         <MT5 Common\Files>\killjoy_px_<login>.json            same quote frame, file transport
//!   FILE  <MT5 Common\Files>\killjoy_mt5_<login>.json   written by KilljoyBridge.mq5
//!         <MT5 Common\Files>\killjoy_lock.json          written by this agent (1 Hz)
//!
//! The file bridge is the default for MT5 because it needs zero setup in the terminal;
//! MT5's WebRequest needs the URL whitelisted by hand in Tools > Options > Expert Advisors.
//!
//! Lock JSON: {"close_positions":true,"day_reset_min":0,"locked":true,"reasons":[...],"ts":...}

use crate::config::BridgeConfig;
use crate::rulebook::{Outcome, Rulebook};
use crate::rules;
use crate::state::{append_jsonl, AccountStats, QuoteFrame, SharedRef, JOURNAL_FILE};
use anyhow::{anyhow, Result};
use log::{debug, info, warn};
use serde::Deserialize;
use std::io::Read;
use std::path::PathBuf;
use std::sync::mpsc::Sender;
use std::thread;
use std::time::{Duration, Instant};
use tiny_http::{Header, Method, Response, Server};

const LOCK_FILE: &str = "killjoy_lock.json";
const STATUS_PREFIX: &str = "killjoy_mt5_";
const QUOTES_PREFIX: &str = "killjoy_px_";
/// The firmware reads lines into a 1024-byte buffer; keep the journal message well inside it.
/// The full text is stored locally in journal.jsonl.
const JOURNAL_CHARS_TO_DEVICE: usize = 400;
const DEFAULT_JOURNAL_MIN: u32 = 40;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct UiCommand {
    token: String,
    text: String,
    rulebook: Option<Rulebook>,
    ssid: String,
    password: String,
}

/// Latest watchlist frame from a bridge. Stored only; agent.rs decides whether it may go to
/// the device (never while locked). Capped at 6 symbols whatever the bridge sends.
fn ingest_quotes(shared: &SharedRef, mut frame: QuoteFrame) {
    frame.q.truncate(crate::config::MAX_TICKER_SYMBOLS);
    let mut s = shared.lock().unwrap();
    s.quotes = frame.q;
    s.news = frame.news;
    s.quotes_at = Some(Instant::now());
}

fn err(code: u16, what: &str) -> (u16, String) {
    (code, format!(r#"{{"error":"{what}"}}"#))
}

fn ingest(shared: &SharedRef, mut st: AccountStats) {
    if st.source.is_empty() || st.account.is_empty() {
        return;
    }
    st.received_unix = chrono::Utc::now().timestamp();
    st.token.clear();
    let mut s = shared.lock().unwrap();
    if !s.stats.contains_key(&st.key()) {
        info!("bridge online: {} ({} {})", st.key(), st.server, st.currency);
    }
    // Tracker: closed trades and trade-rule violations ride along in every report.
    if !s.today.is_empty() {
        let day = s.today.clone();
        let rules_on = s.rulebook.active().map_or(0, |r| r.active_rules());
        let fresh = s.tracker.ingest_checked(&st, &day, st.received_unix, rules_on);
        for v in &fresh {
            warn!("RULE VIOLATION {} on {} ({}): {}", v.rule, v.symbol, v.account, v.action);
        }
        s.new_viols.extend(fresh); // agent.rs runs these through the escalation ladder
    }
    // The lists are in the tracker now; keep the live stats small.
    st.viol.clear();
    st.closed.clear();
    s.stats.insert(st.key(), st);
}

/// POST /v1/rulebook: a new or edited rulebook from the wizard.
fn submit_rulebook(rulebook: Rulebook, shared: &SharedRef, to_device: &Sender<String>) -> (u16, String) {
    let mut s = shared.lock().unwrap();
    let now = chrono::Local::now();
    // Loosening takes effect at the first day reset that is at least 24 h away.
    let reset_text = s.rulebook.active().map_or(rulebook.account.day_reset.clone(), |r| r.account.day_reset.clone());
    let reset = rules::parse_hm(&reset_text).unwrap_or_default();
    let effective = rules::local_unix(rules::next_reset(now.naive_local() + chrono::Duration::hours(24), reset));

    if crate::edition::FREE && rulebook.active_rules() > crate::edition::FREE_MAX_RULES {
        return (
            402,
            serde_json::json!({"error": "free_limit", "max_rules": crate::edition::FREE_MAX_RULES, "rules": rulebook.active_rules()})
                .to_string(),
        );
    }
    let outcome = match s.rulebook.submit(rulebook, now.timestamp(), effective) {
        Ok(o) => o,
        Err(e) => return (400, serde_json::json!({"error": "invalid_rulebook", "detail": format!("{e:#}")}).to_string()),
    };
    match &outcome {
        Outcome::NeedsSeal { hash, rules } => {
            if crate::edition::FREE || (cfg!(feature = "bench") && s.pairing_key.is_empty()) {
                warn!("BENCH BUILD: sealing rulebook {hash} without the device");
                s.rulebook.confirm_seal(hash, now.timestamp());
                s.rb_sync = true;
            } else {
                // The device shows the hash and rule count and waits for a dial hold (IDLE only).
                let _ = to_device.send(serde_json::json!({"t": "seal", "hash": hash, "rules": rules}).to_string());
            }
        }
        Outcome::Applied { .. } | Outcome::Pending { .. } => s.rb_sync = true,
        Outcome::Unchanged => {}
    }
    let body = serde_json::to_value(&outcome).unwrap_or_default();
    if outcome != Outcome::Unchanged {
        // Every change is logged; a loosening request is partner-visible on purpose.
        s.record_event("rulebook_change", body.clone());
    }
    (200, body.to_string())
}

fn route(
    method: &Method,
    path: &str,
    raw: &str,
    token: &str,
    shared: &SharedRef,
    to_device: &Sender<String>,
) -> (u16, String) {
    let token_ok = |given: &str| token.is_empty() || given == token;
    match (method, path) {
        (Method::Post, "/v1/report") => match serde_json::from_str::<AccountStats>(raw) {
            Ok(st) if token_ok(&st.token) => {
                ingest(shared, st);
                (200, shared.lock().unwrap().lock_json())
            }
            Ok(_) => err(401, "bad_token"),
            Err(e) => {
                debug!("bad report: {e}");
                err(400, "bad_json")
            }
        },
        (Method::Get, "/v1/state") => (200, shared.lock().unwrap().lock_json()),
        (Method::Get, "/v1/device") => (200, shared.lock().unwrap().device_json()),
        (Method::Get, "/v1/events") => {
            let s = shared.lock().unwrap();
            let events: Vec<&serde_json::Value> = s.events.iter().collect();
            (200, serde_json::json!({ "events": events }).to_string())
        }
        (Method::Post, "/v1/journal") => {
            let Ok(cmd) = serde_json::from_str::<UiCommand>(raw) else { return err(400, "bad_json") };
            if !token_ok(&cmd.token) {
                return err(401, "bad_token");
            }
            let text = cmd.text.trim();
            let s = shared.lock().unwrap();
            let min = s.journal_need.unwrap_or(DEFAULT_JOURNAL_MIN) as usize;
            if text.chars().count() < min {
                return err(400, "too_short");
            }
            // Keep the entry whether or not the device is waiting for it right now.
            let entry = serde_json::json!({
                "ts": chrono::Utc::now().timestamp(),
                "text": text,
                "lock_reasons": s.lock.reasons,
                "device_reason": s.device.reason,
            });
            append_jsonl(&s.data_dir.join(JOURNAL_FILE), &entry);
            let short: String = text.chars().take(JOURNAL_CHARS_TO_DEVICE).collect();
            let _ = to_device.send(serde_json::json!({"t": "journal", "text": short}).to_string());
            (202, r#"{"sent":true}"#.to_string())
        }
        (Method::Post, "/v1/quotes") => match serde_json::from_str::<QuoteFrame>(raw) {
            Ok(frame) if token_ok(&frame.token) => {
                ingest_quotes(shared, frame);
                (200, r#"{"ok":true}"#.to_string())
            }
            Ok(_) => err(401, "bad_token"),
            Err(_) => err(400, "bad_json"),
        },
        (Method::Post, "/v1/wifi") => {
            let Ok(cmd) = serde_json::from_str::<UiCommand>(raw) else { return err(400, "bad_json") };
            if !token_ok(&cmd.token) {
                return err(401, "bad_token");
            }
            let (ssid, psk) = (cmd.ssid.trim(), cmd.password.as_str());
            let psk_ok = psk.is_empty() || (8..=63).contains(&psk.len());
            if ssid.is_empty() || ssid.len() > 32 || !psk_ok {
                return err(400, "bad_wifi");
            }
            // Passed straight to the device over USB, once, at onboarding. The agent does not
            // store or log the password; the device keeps it in its encrypted NVS.
            let _ = to_device.send(serde_json::json!({"t": "wifi", "ssid": ssid, "psk": psk}).to_string());
            shared.lock().unwrap().wifi = "sent".to_string();
            (202, r#"{"sent":true}"#.to_string())
        }
        (Method::Get, "/v1/stats") => {
            let s = shared.lock().unwrap();
            let mut v = s.tracker.stats_json_since(&s.today, &crate::edition::history_from(&s.today));
            v["edition"] = crate::edition::json();
            (200, v.to_string())
        }
        (Method::Get, "/v1/accounts") => {
            // Today's numbers per connected platform account (the app's dashboard).
            let s = shared.lock().unwrap();
            let v: Vec<serde_json::Value> = s
                .stats
                .values()
                .map(|st| {
                    let mut j = serde_json::to_value(st).unwrap_or_default();
                    if let Some(o) = j.as_object_mut() {
                        o.remove("viol");
                        o.remove("closed");
                    }
                    j
                })
                .collect();
            (200, serde_json::Value::from(v).to_string())
        }
        (Method::Get, "/v1/edition") => (200, crate::edition::json().to_string()),
        (Method::Get, "/v1/rulebook") => {
            let s = shared.lock().unwrap();
            (200, serde_json::to_string(&s.rulebook).unwrap_or_default())
        }
        (Method::Post, "/v1/rulebook") => {
            let cmd = match serde_json::from_str::<UiCommand>(raw) {
                Ok(c) => c,
                Err(e) => return (400, serde_json::json!({"error": "bad_json", "detail": e.to_string()}).to_string()),
            };
            if !token_ok(&cmd.token) {
                return err(401, "bad_token");
            }
            match cmd.rulebook {
                Some(rb) => submit_rulebook(rb, shared, to_device),
                None => err(400, "missing_rulebook"),
            }
        }
        (Method::Post, "/v1/rulebook/cancel") => {
            let Ok(cmd) = serde_json::from_str::<UiCommand>(raw) else { return err(400, "bad_json") };
            if !token_ok(&cmd.token) {
                return err(401, "bad_token");
            }
            let mut s = shared.lock().unwrap();
            let cancelled = s.rulebook.cancel_pending();
            if cancelled {
                s.record_event("rulebook_change", serde_json::json!({"result": "pending_cancelled"}));
            }
            (200, serde_json::json!({ "cancelled": cancelled }).to_string())
        }
        (Method::Post, "/v1/pull") => {
            // "Pull from device": ask the device for its encrypted copy of the trade log.
            // It only answers after a dial hold, and only over USB.
            let Ok(cmd) = serde_json::from_str::<UiCommand>(raw) else { return err(400, "bad_json") };
            if !token_ok(&cmd.token) {
                return err(401, "bad_token");
            }
            let _ = to_device.send(r#"{"t":"pull","from":0}"#.to_string());
            (202, r#"{"sent":true}"#.to_string())
        }
        (Method::Post, "/v1/pair") => {
            let Ok(cmd) = serde_json::from_str::<UiCommand>(raw) else { return err(400, "bad_json") };
            if !token_ok(&cmd.token) {
                return err(401, "bad_token");
            }
            let mut s = shared.lock().unwrap();
            s.pair.requested = Some(Instant::now());
            s.pair.code.clear();
            let _ = to_device.send(r#"{"t":"pair"}"#.to_string());
            (202, r#"{"sent":true}"#.to_string())
        }
        _ => err(404, "not_found"),
    }
}

/// GET /v1/export?fmt=csv|xlsx|json. The token goes in the X-Killjoy-Token header (or
/// ?token=, for a plain download link from the tray UI). The export is decrypted data: it
/// leaves the vault only through this authenticated loopback call.
fn serve_export(req: tiny_http::Request, token: &str, shared: &SharedRef) {
    let query = req.url().split_once('?').map(|x| x.1.to_string()).unwrap_or_default();
    let param = |key: &str| {
        let prefix = format!("{key}=");
        query.split('&').find_map(|kv| kv.strip_prefix(prefix.as_str()).map(str::to_string))
    };
    let from_header =
        req.headers().iter().find(|h| h.field.equiv("X-Killjoy-Token")).map(|h| h.value.as_str().to_string());
    let given = from_header.or_else(|| param("token")).unwrap_or_default();
    let fmt = param("fmt").unwrap_or_else(|| "csv".to_string());

    let (code, bytes, content_type): (u16, Vec<u8>, &str) = if !(token.is_empty() || given == token) {
        (401, br#"{"error":"bad_token"}"#.to_vec(), "application/json")
    } else {
        let mut s = shared.lock().unwrap();
        let out = match fmt.as_str() {
            "csv" => (200, crate::export::csv(&s).into_bytes(), "text/csv; charset=utf-8"),
            "json" => (200, crate::export::json(&s).into_bytes(), "application/json"),
            "xlsx" => match crate::export::xlsx(&s) {
                Ok(b) => (200, b, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                Err(e) => {
                    warn!("xlsx export failed: {e}");
                    (500, br#"{"error":"xlsx_failed"}"#.to_vec(), "application/json")
                }
            },
            _ => (400, br#"{"error":"fmt must be csv, xlsx or json"}"#.to_vec(), "application/json"),
        };
        if out.0 == 200 {
            s.record_event("export", serde_json::json!({"fmt": fmt}));
        }
        out
    };
    let mut resp = Response::from_data(bytes).with_status_code(code);
    if let Ok(h) = Header::from_bytes(&b"Content-Type"[..], content_type.as_bytes()) {
        resp = resp.with_header(h);
    }
    if code == 200 {
        let name = format!("attachment; filename=\"killjoy-export.{fmt}\"");
        if let Ok(h) = Header::from_bytes(&b"Content-Disposition"[..], name.as_bytes()) {
            resp = resp.with_header(h);
        }
    }
    let _ = req.respond(resp);
}

pub fn spawn_http(cfg: &BridgeConfig, shared: SharedRef, to_device: Sender<String>) -> Result<()> {
    if cfg.http_addr.is_empty() {
        return Ok(());
    }
    // Loopback only. The token stops other local software and web pages (CSRF) from feeding
    // fake stats; it does not stop the machine's own admin - nothing running locally can.
    let server = Server::http(cfg.http_addr.as_str()).map_err(|e| anyhow!("bind {}: {e}", cfg.http_addr))?;
    let token = cfg.token.clone();
    thread::Builder::new().name("bridge-http".into()).spawn(move || {
        for mut req in server.incoming_requests() {
            let method = req.method().clone();
            let path = req.url().split('?').next().unwrap_or("").to_string();
            if method == Method::Get && path == "/v1/export" {
                serve_export(req, &token, &shared);
                continue;
            }
            let mut raw = String::new();
            if method == Method::Post {
                let _ = req.as_reader().take(64 * 1024).read_to_string(&mut raw);
            }
            let (code, body) = route(&method, &path, &raw, &token, &shared, &to_device);
            let mut resp = Response::from_string(body).with_status_code(code);
            if let Ok(h) = Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]) {
                resp = resp.with_header(h);
            }
            let _ = req.respond(resp);
        }
    })?;
    info!("HTTP bridge listening on {}", cfg.http_addr);
    Ok(())
}

/// Where MT5 terminals share files. The agent runs as LocalSystem, so it cannot rely on
/// %APPDATA%; scan every user profile instead.
fn resolve_dirs(cfg: &BridgeConfig) -> Vec<PathBuf> {
    if !cfg.mt5_common_dirs.is_empty() {
        return cfg.mt5_common_dirs.iter().filter(|d| d.is_dir()).cloned().collect();
    }
    scan_dirs()
}

#[cfg(windows)]
fn scan_dirs() -> Vec<PathBuf> {
    let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
    let users = PathBuf::from(format!("{drive}\\Users"));
    let mut dirs = Vec::new();
    if let Ok(entries) = std::fs::read_dir(users) {
        for e in entries.flatten() {
            let d = e.path().join("AppData").join("Roaming").join("MetaQuotes").join("Terminal").join("Common").join("Files");
            if d.is_dir() {
                dirs.push(d);
            }
        }
    }
    dirs
}

/// macOS: MetaTrader 5 runs under Wine, so `Common\Files` sits inside a Wine prefix in the
/// user's Library: `~/Library/Application Support/<prefix>/drive_c/users/<name>/AppData/...`
/// (the MetaTrader 5 app uses `net.metaquotes.wine.metatrader5`). The agent runs as root, so
/// it scans every home folder.
#[cfg(not(windows))]
fn scan_dirs() -> Vec<PathBuf> {
    scan_wine_prefixes(std::path::Path::new("/Users"))
}

#[cfg(not(windows))]
fn subdirs(dir: &std::path::Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir)
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect())
        .unwrap_or_default()
}

#[cfg(not(windows))]
fn scan_wine_prefixes(homes: &std::path::Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for home in subdirs(homes) {
        let support = home.join("Library").join("Application Support");
        let mut prefixes = subdirs(&support);
        prefixes.extend(subdirs(&support.join("CrossOver").join("Bottles")));
        for prefix in prefixes {
            for user in subdirs(&prefix.join("drive_c").join("users")) {
                let d = user.join("AppData").join("Roaming").join("MetaQuotes").join("Terminal").join("Common").join("Files");
                if d.is_dir() {
                    dirs.push(d);
                }
            }
        }
    }
    dirs
}

pub fn spawn_files(cfg: &BridgeConfig, shared: SharedRef) {
    let cfg = cfg.clone();
    let spawned = thread::Builder::new().name("bridge-files".into()).spawn(move || {
        let mut dirs: Vec<PathBuf> = Vec::new();
        let mut last_scan: Option<Instant> = None;
        loop {
            if last_scan.map_or(true, |t| t.elapsed() >= Duration::from_secs(30)) {
                let found = resolve_dirs(&cfg);
                if found != dirs {
                    info!("MT5 file bridge dirs: {found:?}");
                }
                dirs = found;
                last_scan = Some(Instant::now());
            }
            let lock_json = shared.lock().unwrap().lock_json();
            for dir in &dirs {
                // Plain overwrite: the EA tolerates a torn read (it just retries next second).
                let _ = std::fs::write(dir.join(LOCK_FILE), &lock_json);
                read_status_files(dir, cfg.bridge_stale_s, &shared);
            }
            // Quotes arrive at about 2 Hz, so look for them twice per pass.
            for _ in 0..2 {
                for dir in &dirs {
                    read_quote_files(dir, &shared);
                }
                thread::sleep(Duration::from_millis(500));
            }
        }
    });
    if let Err(e) = spawned {
        warn!("could not start file bridge: {e}");
    }
}

/// killjoy_px_<login>.json, rewritten by the EA every 500 ms. Only a file touched in the last
/// 3 s counts; a stale price is worse than no price.
fn read_quote_files(dir: &PathBuf, shared: &SharedRef) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_lowercase();
        if !name.starts_with(QUOTES_PREFIX) || !name.ends_with(".json") {
            continue;
        }
        let fresh = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .map_or(false, |age| age.as_secs() <= 3);
        if !fresh {
            continue;
        }
        let Ok(bytes) = std::fs::read(e.path()) else { continue };
        if let Ok(frame) = serde_json::from_slice::<QuoteFrame>(&bytes) {
            ingest_quotes(shared, frame);
        }
    }
}

fn read_status_files(dir: &PathBuf, stale_s: u64, shared: &SharedRef) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_lowercase();
        if !name.starts_with(STATUS_PREFIX) || !name.ends_with(".json") {
            continue;
        }
        // Only live files count. A leftover file from yesterday must not re-trigger a breach.
        let fresh = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .map_or(false, |age| age.as_secs() <= stale_s);
        if !fresh {
            continue;
        }
        let Ok(bytes) = std::fs::read(e.path()) else { continue };
        if let Ok(st) = serde_json::from_slice::<AccountStats>(&bytes) {
            ingest(shared, st);
        }
    }
}

#[cfg(all(test, not(windows)))]
mod mac_tests {
    #[test]
    fn finds_common_files_inside_wine_prefixes() {
        let root = std::env::temp_dir().join(format!("killjoy-wine-test-{}", std::process::id()));
        let tail = "drive_c/users/me/AppData/Roaming/MetaQuotes/Terminal/Common/Files";
        let a = root.join("me/Library/Application Support/net.metaquotes.wine.metatrader5").join(tail);
        let b = root.join("me/Library/Application Support/CrossOver/Bottles/MT5").join(tail);
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::create_dir_all(root.join("other/Library/Application Support/Something")).unwrap();
        let mut found = super::scan_wine_prefixes(&root);
        found.sort();
        let mut want = vec![a, b];
        want.sort();
        assert_eq!(found, want);
        let _ = std::fs::remove_dir_all(&root);
    }
}
