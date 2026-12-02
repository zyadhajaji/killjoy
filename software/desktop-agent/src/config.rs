//! Config file (TOML): machine settings only (device, blocklist, bridge, paths). Every field
//! has a default so a partial file is valid. The trading rules are NOT here: they live in the
//! sealed rulebook (rulebook.rs), which cannot be edited by changing a file and restarting.

use anyhow::{Context, Result};
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Config {
    pub device: DeviceConfig,
    pub blocklist: BlocklistConfig,
    pub bridge: BridgeConfig,
    pub ticker: TickerConfig,
    pub reports: ReportsConfig,
    pub paths: PathsConfig,
}

/// Opt-in email reports. Everything defaults to off; nothing leaves the PC otherwise.
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct ReportsConfig {
    pub enabled: bool,
    /// The user's own address.
    pub email: String,
    pub daily: bool,
    pub weekly: bool,
    /// Attach the CSV / XLSX export (separate opt-in).
    pub attach: bool,
    /// Copy to the accountability partner (separate opt-in).
    pub partner_copy: bool,
    pub partner_email: String,
    /// "relay" (KILLJOY mail relay, recommended) or "smtp" (the user's own server).
    pub transport: String,
    pub relay_url: String,
}

impl Default for ReportsConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            email: String::new(),
            daily: true,
            weekly: true,
            attach: false,
            partner_copy: false,
            partner_email: String::new(),
            transport: "relay".to_string(),
            relay_url: String::new(),
        }
    }
}

/// Live prices on the device. Not a rule: changing it needs no seal.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct TickerConfig {
    /// Up to 6 symbols, named exactly as in the broker's Market Watch. Empty = ticker off.
    pub symbols: Vec<String>,
}

pub const MAX_TICKER_SYMBOLS: usize = 6;

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct DeviceConfig {
    pub require_device: bool,
    pub port: String,
    pub usb_vid: u16,
    pub usb_pid: u16,
    pub baud: u32,
    pub heartbeat_timeout_ms: u64,
    pub link_loss_grace_s: u64,
    pub pairing_key_hex: String,
}

impl Default for DeviceConfig {
    fn default() -> Self {
        Self {
            require_device: true,
            port: String::new(),
            usb_vid: 0x303A,
            usb_pid: 0x1001,
            baud: 115_200,
            heartbeat_timeout_ms: 5_000,
            link_loss_grace_s: 20,
            pairing_key_hex: String::new(),
        }
    }
}

#[cfg(not(target_os = "macos"))]
const DEFAULT_PROCESSES: &[&str] = &["terminal64.exe", "terminal.exe", "ctrader.exe", "ninjatrader.exe"];
/// macOS: app names (everything inside "<name>.app" is matched), plus the Windows terminals
/// that run under Wine.
#[cfg(target_os = "macos")]
const DEFAULT_PROCESSES: &[&str] =
    &["MetaTrader 5", "MetaTrader 4", "terminal64.exe", "terminal.exe", "cTrader", "TradingView"];

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct BlocklistConfig {
    pub processes: Vec<String>,
    pub domains: Vec<String>,
    pub kill_grace_s: u64,
}

impl Default for BlocklistConfig {
    fn default() -> Self {
        Self {
            processes: DEFAULT_PROCESSES.iter().map(|s| s.to_string()).collect(),
            domains: vec!["tradingview.com".to_string()],
            kill_grace_s: 5,
        }
    }
}

/// What happens to open positions when a rule or the kill switch locks.
/// (Link loss and the session schedule never flatten, whatever this says.)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnLock {
    /// Close everything at once, then close the terminals.
    Flatten,
    /// Block new entries immediately; bridged terminals stay open for `flatten_window_s`
    /// while positions are open so the trader can exit them. Then `window_end` applies.
    FlattenWindow,
    /// Never touch positions; terminals close after `kill_grace_s`. Positions ride on their
    /// server-side SL/TP with nobody able to manage them from this PC.
    Leave,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowEnd {
    Flatten,
    Leave,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct BridgeConfig {
    pub http_addr: String,
    pub token: String,
    pub mt5_common_dirs: Vec<PathBuf>,
    pub on_lock: OnLock,
    pub flatten_window_s: u64,
    pub window_end: WindowEnd,
    pub require_mt5_bridge: bool,
    pub bridge_stale_s: u64,
    pub bridge_grace_s: u64,
}

impl Default for BridgeConfig {
    fn default() -> Self {
        Self {
            http_addr: "127.0.0.1:47600".to_string(),
            token: String::new(),
            mt5_common_dirs: Vec::new(),
            on_lock: OnLock::FlattenWindow,
            flatten_window_s: 300,
            window_end: WindowEnd::Leave,
            require_mt5_bridge: false,
            bridge_stale_s: 20,
            bridge_grace_s: 90,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct PathsConfig {
    pub state_file: PathBuf,
    pub log_file: PathBuf,
    pub hosts_file: PathBuf,
}

impl Default for PathsConfig {
    fn default() -> Self {
        if cfg!(windows) {
            Self {
                state_file: PathBuf::from(r"C:\ProgramData\Killjoy\state.json"),
                log_file: PathBuf::from(r"C:\ProgramData\Killjoy\agent.log"),
                hosts_file: PathBuf::from(r"C:\Windows\System32\drivers\etc\hosts"),
            }
        } else {
            Self {
                state_file: PathBuf::from("/Library/Application Support/Killjoy/state.json"),
                log_file: PathBuf::from("/Library/Logs/Killjoy/agent.log"),
                hosts_file: PathBuf::from("/etc/hosts"),
            }
        }
    }
}

pub fn default_config_path() -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(r"C:\ProgramData\Killjoy\killjoy.toml")
    } else {
        PathBuf::from("/Library/Application Support/Killjoy/killjoy.toml")
    }
}

impl Config {
    pub fn load(path: &Path) -> Result<Config> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("reading config {}", path.display()))?;
        let cfg: Config =
            toml::from_str(&text).with_context(|| format!("parsing config {}", path.display()))?;
        cfg.validate()?;
        Ok(cfg)
    }

    /// Fail at startup, not in the middle of a trading session.
    pub fn validate(&self) -> Result<()> {
        anyhow::ensure!(
            self.ticker.symbols.len() <= MAX_TICKER_SYMBOLS,
            "ticker.symbols: at most {MAX_TICKER_SYMBOLS} symbols"
        );
        for s in &self.ticker.symbols {
            anyhow::ensure!(
                !s.is_empty() && s.len() <= 16 && !s.contains([',', '"', '\\', ' ']),
                "ticker.symbols: bad symbol '{s}'"
            );
        }
        let key = self.device.pairing_key_hex.trim();
        if !key.is_empty() {
            let bytes = hex::decode(key).context("device.pairing_key_hex is not valid hex")?;
            anyhow::ensure!(bytes.len() >= 16, "device.pairing_key_hex must be at least 16 bytes");
        }
        Ok(())
    }
}
