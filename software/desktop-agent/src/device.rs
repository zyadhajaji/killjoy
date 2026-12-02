//! USB serial link to the KILLJOY device. Newline-delimited JSON, 1 Hz heartbeat both ways.
//! Contract: hardware/HARDWARE.md section 6.3 (firmware/src/main.cpp is the reference).
//!
//!   agent  -> device  {"t":"hello"}                                   until it answers
//!   agent  -> device  {"t":"hb","nonce":"9f2c...","ts":1764500000}    1 Hz
//!   agent  -> device  lock_req / status / journal / pair              (queued by agent.rs, bridge.rs)
//!   device -> agent   {"t":"hello","product":"KILLJOY","id":..,"fw":..,"proto":..}
//!   device -> agent   {"t":"hb","state":"UNLOCKED|LOCKED|COOLDOWN","reason":"..","ctr":42,
//!                      "nonce":"..","cooldown_s":0,"sig":"<hex>", + unsigned extras}
//!   device -> agent   {"t":"dial","trades":4,"ctr":42}
//!   device -> agent   {"t":"journal","need":true,"min_chars":40}  /  {"t":"journal","ok":true}
//!   device -> agent   {"t":"pair","step":"confirm","code":"483920"} then {"step":"key","key":"<64 hex>"}
//!   device -> agent   {"t":"ev","e":"resume_glitch","n":2,"max":3,"ctr":..}
//!
//!   sig = HMAC-SHA256(pairing_key, "{state}|{reason}|{ctr}|{nonce}")
//!
//! Wire states: IDLE = LOCKED/"idle", session = UNLOCKED/"", break = COOLDOWN/"break",
//! locked = LOCKED/<reason>, unlock ritual = COOLDOWN/<lock reason>.
//!
//! Trust rule (fail-closed, asymmetric):
//!   * Nothing from a port counts until it answered hello as KILLJOY (every ESP32-S3 board
//!     shares the default VID/PID).
//!   * A message saying LOCKED / COOLDOWN is always accepted - locking never needs proof.
//!   * Without a pairing key no UNLOCKED is ever accepted (release builds; the `bench` Cargo
//!     feature is the only exception and cannot be switched on from the config file).
//!   * A message saying UNLOCKED only counts with a valid signature over a nonce we issued in
//!     the last few seconds and a counter that has not gone backwards. Otherwise it is ignored
//!     and the heartbeat timer keeps running towards "device_link_lost".

use crate::config::DeviceConfig;
use crate::state::{AccountStats, DeviceState, SharedRef, KEY_FILE};
use anyhow::{bail, Context, Result};
use hmac::{Hmac, Mac};
use log::{debug, info, warn};
use serde::Deserialize;
use serialport::SerialPortType;
use sha2::Sha256;
use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::sync::mpsc::Receiver;
use std::thread;
use std::time::{Duration, Instant};

const HEARTBEAT_EVERY: Duration = Duration::from_secs(1);
const HELLO_EVERY: Duration = Duration::from_secs(2);
const HELLO_TIMEOUT: Duration = Duration::from_secs(6);
const PAIR_WINDOW: Duration = Duration::from_secs(120);
const NONCES_KEPT: usize = 5;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct DevMsg {
    t: String,
    // hb
    state: String,
    reason: String,
    ctr: u64,
    nonce: String,
    cooldown_s: u32,
    sig: String,
    until: i64,
    resumes: u32,
    ui: String,
    // hello
    product: String,
    id: String,
    fw: String,
    // dial ("a": A+ setup confirm, 1 = yes, 0 = no, absent = not asked)
    trades: u32,
    a: Option<u8>,
    // journal, seal
    need: bool,
    min_chars: u32,
    ok: Option<bool>,
    hash: String,
    // wifi
    ip: String,
    // honour answers, log pull
    k: String,
    i: u32,
    d: String,
    // pair
    step: String,
    code: String,
    key: String,
    // ev / err
    e: String,
    n: u32,
    max: u32,
}

pub fn spawn(cfg: DeviceConfig, shared: SharedRef, outbox: Receiver<String>) {
    thread::Builder::new()
        .name("device".into())
        .spawn(move || {
            if shared.lock().unwrap().pairing_key.is_empty() {
                if cfg!(feature = "bench") {
                    warn!("##############################################################");
                    warn!("# BENCH BUILD, NO PAIRING KEY: UNSIGNED UNLOCKED IS ACCEPTED #");
                    warn!("# This build must never be shipped.                          #");
                    warn!("##############################################################");
                } else {
                    info!("not paired: everything stays LOCKED until a device is paired");
                }
            }
            let mut attempt: usize = 0;
            loop {
                if let Err(e) = session(&cfg, &shared, &outbox, attempt) {
                    debug!("device link: {e:#}");
                }
                attempt = attempt.wrapping_add(1);
                shared.lock().unwrap().device.connected = false;
                // Drop queued messages; the main loop re-sends lock requests while they matter.
                while outbox.try_recv().is_ok() {}
                thread::sleep(Duration::from_secs(1));
            }
        })
        .expect("spawn device thread");
}

fn candidate_ports(cfg: &DeviceConfig) -> Result<Vec<String>> {
    if !cfg.port.is_empty() {
        return Ok(vec![cfg.port.clone()]);
    }
    let mut names = Vec::new();
    for p in serialport::available_ports().context("listing serial ports")? {
        if let SerialPortType::UsbPort(usb) = &p.port_type {
            if usb.vid == cfg.usb_vid && usb.pid == cfg.usb_pid {
                names.push(p.port_name.clone());
            }
        }
    }
    Ok(names)
}

fn due(last: Option<Instant>, every: Duration) -> bool {
    last.map_or(true, |t| t.elapsed() >= every)
}

/// One connection lifetime. Returns Err when the port disappears or is not a KILLJOY.
fn session(cfg: &DeviceConfig, shared: &SharedRef, outbox: &Receiver<String>, attempt: usize) -> Result<()> {
    let ports = candidate_ports(cfg)?;
    if ports.is_empty() {
        bail!("no serial port with vid {:04x} pid {:04x}", cfg.usb_vid, cfg.usb_pid);
    }
    // Several ESP32 boards may be plugged in: try them in turn, one per attempt.
    let name = ports[attempt % ports.len()].clone();
    let mut port = serialport::new(name.as_str(), cfg.baud)
        .timeout(Duration::from_millis(100))
        .open()
        .with_context(|| format!("opening {name}"))?;
    // CDC-ACM only transmits once DTR is asserted. The production firmware (TinyUSB CDC)
    // ignores DTR/RTS for reset; the bench "dev" build does not.
    let _ = port.write_data_terminal_ready(true);

    let opened = Instant::now();
    let mut confirmed = false;
    let mut last_hello: Option<Instant> = None;
    let mut nonces: VecDeque<String> = VecDeque::new();
    let mut last_hb: Option<Instant> = None;
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 256];

    loop {
        if !confirmed {
            if opened.elapsed() >= HELLO_TIMEOUT {
                bail!("{name} did not identify as KILLJOY");
            }
            if due(last_hello, HELLO_EVERY) {
                write_line(&mut *port, r#"{"t":"hello"}"#)?;
                last_hello = Some(Instant::now());
            }
        }
        if due(last_hb, HEARTBEAT_EVERY) {
            let nonce = format!("{:016x}", rand::random::<u64>());
            let hb = serde_json::json!({"t": "hb", "nonce": nonce, "ts": chrono::Utc::now().timestamp()});
            write_line(&mut *port, &hb.to_string())?;
            nonces.push_back(nonce);
            while nonces.len() > NONCES_KEPT {
                nonces.pop_front();
            }
            last_hb = Some(Instant::now());
        }
        if confirmed {
            while let Ok(line) = outbox.try_recv() {
                write_line(&mut *port, &line)?;
            }
        }

        match port.read(&mut chunk) {
            Ok(0) => {}
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                    let line: Vec<u8> = buf.drain(..=pos).collect();
                    let was = confirmed;
                    handle_line(&line, &nonces, shared, &mut confirmed);
                    if confirmed && !was {
                        info!("KILLJOY device on {name}");
                    }
                }
                if buf.len() > 8192 {
                    buf.clear(); // garbage without newlines (boot ROM noise)
                }
            }
            Err(e) if e.kind() == ErrorKind::TimedOut => {}
            Err(e) => return Err(e).context("serial read"),
        }
    }
}

fn write_line<W: Write + ?Sized>(port: &mut W, line: &str) -> Result<()> {
    port.write_all(line.as_bytes()).context("serial write")?;
    port.write_all(b"\n").context("serial write")?;
    Ok(())
}

fn handle_line(raw: &[u8], nonces: &VecDeque<String>, shared: &SharedRef, confirmed: &mut bool) {
    let Ok(text) = std::str::from_utf8(raw) else { return };
    let text = text.trim();
    if !text.starts_with('{') {
        return; // ESP-IDF log lines share the port
    }
    let Ok(msg) = serde_json::from_str::<DevMsg>(text) else { return };

    if msg.t == "hello" {
        if msg.product == "KILLJOY" {
            *confirmed = true;
            let mut s = shared.lock().unwrap();
            s.device.connected = true;
            s.rb_sync = true; // agent.rs re-sends the rulebook hash and the checklist
            debug!("device id {} fw {}", msg.id, msg.fw);
        }
        return;
    }
    if !*confirmed {
        return;
    }
    match msg.t.as_str() {
        "hb" | "state" => on_heartbeat(msg, nonces, shared),
        "dial" => on_dial(msg, shared),
        "journal" => on_journal(msg, shared),
        "pair" => on_pair(msg, shared),
        "seal" => on_seal(msg, shared),
        "hon" => on_honour(msg, shared),
        "pull" | "pd" | "pe" => on_pull(msg, shared),
        "log" => {} // ack of a mirrored record; the mirror is best-effort
        "wifi" => {
            // Result of provisioning. Wi-Fi is never an unlock path: nothing here touches state.
            let mut s = shared.lock().unwrap();
            s.wifi = if msg.ok == Some(true) { format!("connected {}", msg.ip) } else { format!("failed {}", msg.e) };
            let ok = msg.ok == Some(true);
            s.record_event("wifi", serde_json::json!({"ok": ok}));
        }
        "ev" => on_event(msg, shared),
        "err" => debug!("device error: {}", msg.e),
        _ => {}
    }
}

fn on_heartbeat(msg: DevMsg, nonces: &VecDeque<String>, shared: &SharedRef) {
    let claimed = DeviceState::parse(&msg.state);
    let mut s = shared.lock().unwrap();
    // No key: nothing can be verified. Release builds then never accept UNLOCKED (and agent.rs
    // locks with reason "unpaired"); only the `bench` Cargo feature skips the check.
    let trusted = if s.pairing_key.is_empty() {
        cfg!(feature = "bench")
    } else {
        verify(&s.pairing_key, &msg, nonces, s.device.ctr)
    };

    if !trusted && claimed == DeviceState::Unlocked {
        // Unauthenticated UNLOCKED: ignore. (Also the normal case for the very first heartbeat
        // after plug-in, before the device has seen one of our nonces.)
        debug!("ignored unverified UNLOCKED from device");
        return;
    }
    if s.device.state != claimed || s.device.reason != msg.reason {
        info!(
            "device {:?}/'{}' -> {:?}/'{}' (ctr {})",
            s.device.state, s.device.reason, claimed, msg.reason, msg.ctr
        );
    }
    if claimed != DeviceState::Cooldown {
        s.journal_need = None;
    }
    s.device.state = claimed;
    s.device.reason = msg.reason;
    s.device.cooldown_s = msg.cooldown_s;
    s.device.until_unix = msg.until;
    s.device.resumes = msg.resumes;
    s.device.ui = msg.ui;
    if trusted {
        // Only a verified message may move the counter; an unauthenticated "be stricter"
        // message must not be able to poison it.
        s.device.ctr = msg.ctr;
    }
    s.device.last_valid = Some(Instant::now());
}

/// Manual trade count from the dial. Fed to the rules engine as its own "account" so
/// max_trades_per_day also works for platforms without a bridge. The device resets the count
/// at its day boundary; agent.rs drops reports older than the day reset.
fn on_dial(msg: DevMsg, shared: &SharedRef) {
    let st = AccountStats {
        source: "dial".to_string(),
        account: "device".to_string(),
        trades_opened: msg.trades,
        trades_closed: msg.trades,
        received_unix: chrono::Utc::now().timestamp(),
        ..Default::default()
    };
    info!("dial: {} manual trades today", msg.trades);
    let mut s = shared.lock().unwrap();
    s.stats.insert(st.key(), st);
    if let Some(a) = msg.a {
        // Ritual rule "A+ setup?": answered on the dial for this trade. Logged for the tracker.
        s.record_event("a_plus", serde_json::json!({"yes": a == 1, "trade": msg.trades}));
    }
}

/// Reply to our `seal` request: the trader held the dial on the device to confirm the rulebook
/// with this hash.  sig = HMAC-SHA256(pairing_key, "seal|{hash}|{ctr}")
fn on_seal(msg: DevMsg, shared: &SharedRef) {
    let mut s = shared.lock().unwrap();
    if msg.ok != Some(true) {
        info!("device did not seal the rulebook (declined or timed out)");
        s.record_event("rulebook_seal_declined", serde_json::json!({"hash": msg.hash}));
        return;
    }
    let genuine = if s.pairing_key.is_empty() {
        cfg!(feature = "bench")
    } else {
        let input = format!("seal|{}|{}", msg.hash, msg.ctr);
        match (hex::decode(&msg.sig), Hmac::<Sha256>::new_from_slice(&s.pairing_key)) {
            (Ok(sig), Ok(mut mac)) => {
                mac.update(input.as_bytes());
                mac.verify_slice(&sig).is_ok()
            }
            _ => false,
        }
    };
    if !genuine {
        warn!("ignored seal confirmation with a bad signature");
        return;
    }
    let now = chrono::Utc::now().timestamp();
    if s.rulebook.confirm_seal(&msg.hash, now) {
        info!("rulebook {} sealed at the device", msg.hash);
        s.record_event("rulebook_sealed", serde_json::json!({"hash": msg.hash}));
        s.rb_sync = true;
    } else {
        warn!("device sealed hash {} but no draft with that hash is waiting", msg.hash);
    }
}

fn on_journal(msg: DevMsg, shared: &SharedRef) {
    let mut s = shared.lock().unwrap();
    if msg.need {
        // Sent every 5 s while the ritual waits. The tray UI polls GET /v1/device and posts the
        // text to POST /v1/journal.
        if s.journal_need.is_none() {
            info!("device is waiting for the journal entry (min {} chars)", msg.min_chars);
        }
        s.journal_need = Some(msg.min_chars.max(1));
    } else if let Some(ok) = msg.ok {
        info!("device {} the journal entry", if ok { "accepted" } else { "rejected" });
        if ok {
            s.journal_need = None;
            s.record_event("journal_accepted", serde_json::json!({}));
        }
    }
}

/// Pairing: the UI asks (POST /v1/pair), the device shows a 6-digit code and sends it to us,
/// the user compares both and presses the dial, the device sends the key. A key that arrives
/// without a recent request from our side is ignored.
fn on_pair(msg: DevMsg, shared: &SharedRef) {
    let mut s = shared.lock().unwrap();
    let asked = s.pair.requested.map_or(false, |t| t.elapsed() <= PAIR_WINDOW);
    match msg.step.as_str() {
        "confirm" if asked => s.pair.code = msg.code,
        "key" if asked => {
            let Ok(key) = hex::decode(msg.key.trim()) else { return };
            if key.len() != 32 {
                warn!("pairing key has wrong length ({})", key.len());
                return;
            }
            let path = s.data_dir.join(KEY_FILE);
            if let Err(e) = std::fs::write(&path, msg.key.trim()) {
                // Paired for this run only; say so rather than pretend.
                log::error!("cannot store pairing key in {}: {e}", path.display());
            }
            s.pairing_key = key;
            s.pair.requested = None;
            s.pair.code.clear();
            info!("paired with device {}", msg.id);
            s.record_event("paired", serde_json::json!({"device": msg.id}));
        }
        "timeout" => {
            s.pair.requested = None;
            s.pair.code.clear();
        }
        _ => warn!("ignored unsolicited pair message (step '{}')", msg.step),
    }
}

fn on_event(msg: DevMsg, shared: &SharedRef) {
    if msg.e == "resume_glitch" {
        // Quick resume after a link loss / reboot: legitimate, but a pattern worth showing.
        warn!("device quick-resumed the session after a glitch ({}/{} today)", msg.n, msg.max);
    } else {
        info!("device event: {}", msg.e);
    }
    let detail = serde_json::json!({"n": msg.n, "max": msg.max, "ctr": msg.ctr});
    shared.lock().unwrap().record_event(&format!("device:{}", msg.e), detail);
}

/// An honour rule was answered on the dial: {"t":"hon","k":"s"|"t","i":0,"ok":true}.
/// k = "s" session item (checklist), "t" per-trade confirm; ok = confirmed, false = skipped.
fn on_honour(msg: DevMsg, shared: &SharedRef) {
    let when = if msg.k == "t" { "trade" } else { "session" };
    let mut s = shared.lock().unwrap();
    let text = match s.rulebook.active() {
        Some(rb) => rb.honour(when).get(msg.i as usize).map(|t| t.to_string()),
        None => None,
    };
    let Some(text) = text else { return };
    let confirmed = msg.ok == Some(true);
    let day = s.today.clone();
    s.tracker.record_honour(&text, when, confirmed, &day, chrono::Utc::now().timestamp());
    info!("honour rule '{text}' {}", if confirmed { "confirmed" } else { "skipped" });
}

/// "Pull from device" (USB only, after a dial hold on the device):
///   device -> {"t":"pull","ok":true,"n":412}      transfer starts, n records follow
///   device -> {"t":"pd","i":0,"d":"T|..."}        one record per message
///   device -> {"t":"pe","n":412}                  done
/// Records land in device-pull.jsonl (encrypted like every other data file). Merging them
/// back into trades.jsonl is not implemented.
fn on_pull(msg: DevMsg, shared: &SharedRef) {
    let mut s = shared.lock().unwrap();
    match msg.t.as_str() {
        "pull" if msg.ok == Some(true) => {
            info!("device log transfer started ({} records)", msg.n);
            s.pull = Some(Vec::new());
        }
        "pull" => {
            info!("device declined the log transfer");
            s.pull = None;
        }
        "pd" => {
            if let Some(buf) = s.pull.as_mut() {
                if buf.len() < 100_000 {
                    buf.push(msg.d);
                }
            }
        }
        _ => {
            let Some(records) = s.pull.take() else { return };
            let path = s.data_dir.join("device-pull.jsonl");
            for r in &records {
                crate::state::append_jsonl(&path, &serde_json::json!(r));
            }
            let complete = records.len() as u32 == msg.n;
            info!("device log transfer finished: {} of {} records", records.len(), msg.n);
            s.record_event("device_pull", serde_json::json!({"records": records.len(), "expected": msg.n, "complete": complete}));
        }
    }
}

fn signing_input(msg: &DevMsg) -> String {
    format!("{}|{}|{}|{}", msg.state, msg.reason, msg.ctr, msg.nonce)
}

fn verify(key: &[u8], msg: &DevMsg, nonces: &VecDeque<String>, last_ctr: u64) -> bool {
    if msg.ctr < last_ctr || !nonces.iter().any(|n| n == &msg.nonce) {
        return false;
    }
    let Ok(sig) = hex::decode(&msg.sig) else { return false };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(key) else { return false };
    mac.update(signing_input(msg).as_bytes());
    mac.verify_slice(&sig).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signed(key: &[u8], state: &str, ctr: u64, nonce: &str) -> DevMsg {
        let mut msg = DevMsg {
            t: "hb".into(),
            state: state.into(),
            ctr,
            nonce: nonce.into(),
            ..Default::default()
        };
        let mut mac = Hmac::<Sha256>::new_from_slice(key).unwrap();
        mac.update(signing_input(&msg).as_bytes());
        msg.sig = hex::encode(mac.finalize().into_bytes());
        msg
    }

    #[test]
    fn accepts_fresh_signed_message() {
        let key = b"0123456789abcdef0123456789abcdef";
        let nonces: VecDeque<String> = VecDeque::from(vec!["n1".to_string(), "n2".to_string()]);
        assert!(verify(key, &signed(key, "UNLOCKED", 7, "n2"), &nonces, 7));
    }

    #[test]
    fn rejects_replay_wrong_key_and_old_counter() {
        let key = b"0123456789abcdef0123456789abcdef";
        let nonces: VecDeque<String> = VecDeque::from(vec!["n2".to_string()]);
        // nonce we never issued (or issued too long ago) = replay
        assert!(!verify(key, &signed(key, "UNLOCKED", 7, "n1"), &nonces, 7));
        // wrong key
        assert!(!verify(key, &signed(b"another-key-another-key-another!", "UNLOCKED", 7, "n2"), &nonces, 7));
        // counter went backwards
        assert!(!verify(key, &signed(key, "UNLOCKED", 6, "n2"), &nonces, 7));
        // tampered field
        let mut m = signed(key, "LOCKED", 8, "n2");
        m.state = "UNLOCKED".into();
        assert!(!verify(key, &m, &nonces, 7));
    }

    #[test]
    fn parses_firmware_heartbeat_with_extras() {
        let line = r#"{"t":"hb","state":"COOLDOWN","reason":"break","ctr":9,"nonce":"ab","cooldown_s":1200,"sig":"00","ui":"BREAK","trades":3,"max_trades":5,"pnl":-120,"max_loss":200,"session":1,"sessions":2,"resumes":1,"left_s":0,"until":0,"up_s":4000}"#;
        let msg: DevMsg = serde_json::from_str(line).unwrap();
        assert_eq!(DeviceState::parse(&msg.state), DeviceState::Cooldown);
        assert_eq!((msg.reason.as_str(), msg.resumes, msg.cooldown_s), ("break", 1, 1200));
    }
}
