//! KILLJOY desktop agent.
//!
//!   killjoy-agent run     [--config <path>]   foreground, logs to the console (development)
//!   killjoy-agent service [--config <path>]   started by the Windows Service Control Manager
//!                                             (macOS: by launchd, as a LaunchDaemon)
//!   killjoy-agent check   [--config <path>] [--rulebook <file.json>]   validate and exit
//!
//! Needs Administrator / LocalSystem (root on macOS): it edits the hosts file and terminates processes.
//! The tray UI (Tauri) is a separate, unprivileged process and is not part of this skeleton.

mod agent;
mod edition;
mod blocker;
mod bridge;
mod config;
mod device;
mod export;
mod reports;
mod rulebook;
mod rules;
#[cfg(windows)]
mod service;
mod state;
mod tracker;
mod vault;

use anyhow::{bail, Context, Result};
use config::Config;
use simplelog::{ColorChoice, CombinedLogger, LevelFilter, SharedLogger, TermLogger, TerminalMode, WriteLogger};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

pub fn init_logging(log_file: &Path, console: bool) {
    let mut loggers: Vec<Box<dyn SharedLogger>> = Vec::new();
    if console {
        loggers.push(TermLogger::new(
            LevelFilter::Info,
            simplelog::Config::default(),
            TerminalMode::Mixed,
            ColorChoice::Auto,
        ));
    }
    if let Some(dir) = log_file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(log_file) {
        loggers.push(WriteLogger::new(LevelFilter::Info, simplelog::Config::default(), f));
    }
    let _ = CombinedLogger::init(loggers);
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = args.first().map(String::as_str).unwrap_or("run");
    let config_path = args
        .iter()
        .position(|a| a == "--config")
        .and_then(|i| args.get(i + 1))
        .map(PathBuf::from)
        .unwrap_or_else(config::default_config_path);

    match command {
        "check" => {
            let cfg = Config::load(&config_path)?;
            println!("config OK: {}", config_path.display());
            println!(
                "  {} processes, {} domains, require_device={}",
                cfg.blocklist.processes.len(),
                cfg.blocklist.domains.len(),
                cfg.device.require_device
            );
            // Optional: also validate a rulebook JSON file (the wizard's output or a preset).
            if let Some(path) = args.iter().position(|a| a == "--rulebook").and_then(|i| args.get(i + 1)) {
                let text = std::fs::read_to_string(path).with_context(|| format!("reading {path}"))?;
                let rb: rulebook::Rulebook = serde_json::from_str(&text).with_context(|| format!("parsing {path}"))?;
                rb.validate()?;
                println!("rulebook OK: {path}  hash {}  {} rules on", rb.hash(), rb.active_rules());
            }
            Ok(())
        }
        "run" => {
            let cfg = Config::load(&config_path)?;
            init_logging(&cfg.paths.log_file, true);
            log::info!("killjoy-agent {} (console mode)", env!("CARGO_PKG_VERSION"));
            // Console mode has no stop signal: Ctrl+C ends the process. If it was LOCKED, the
            // hosts block and the persisted state stay behind on purpose.
            agent::run(cfg, Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)))
        }
        "service" => run_service(config_path),
        other => bail!("unknown command '{other}' (expected: run | service | check)"),
    }
}

#[cfg(windows)]
fn run_service(config_path: PathBuf) -> Result<()> {
    service::start(config_path).context("service dispatcher (this command must be started by the SCM)")
}

/// macOS: started by launchd from /Library/LaunchDaemons/com.killjoy.agent.plist (RunAtLoad,
/// KeepAlive). No console; everything goes to the log file. launchd restarts the agent if it
/// is killed, and the lock is persisted, so it is re-applied on the way back up.
#[cfg(not(windows))]
fn run_service(config_path: PathBuf) -> Result<()> {
    let cfg = Config::load(&config_path)?;
    init_logging(&cfg.paths.log_file, false);
    log::info!("killjoy-agent {} (service)", env!("CARGO_PKG_VERSION"));
    agent::run(cfg, Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)))
}
