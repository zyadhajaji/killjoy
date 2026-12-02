//! Windows service wrapper.
//!
//! Tamper resistance that stays on the right side of "potentially unwanted software":
//!   * runs as LocalSystem, so ending it from Task Manager needs elevation
//!   * SCM recovery actions restart it within a second (set by scripts/install-service.ps1)
//!   * a STOP request is refused while LOCKED (disclosed in the installer and the docs)
//!   * while UNLOCKED it stops and uninstalls like any other program
//!   * OS shutdown is always honoured; the lock is persisted and re-applied at boot

use crate::agent;
use crate::config::Config;
use anyhow::{anyhow, Result};
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, OnceLock};
use std::time::Duration;
use windows_service::service::{
    ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::{define_windows_service, service_dispatcher};

pub const SERVICE_NAME: &str = "KilljoyAgent";
const ERROR_ACCESS_DENIED: u32 = 5;

static CONFIG_PATH: OnceLock<PathBuf> = OnceLock::new();

define_windows_service!(ffi_service_main, service_main);

pub fn start(config_path: PathBuf) -> windows_service::Result<()> {
    let _ = CONFIG_PATH.set(config_path);
    service_dispatcher::start(SERVICE_NAME, ffi_service_main)
}

fn service_main(_args: Vec<OsString>) {
    if let Err(e) = run() {
        log::error!("service failed: {e:#}");
    }
}

fn status(state: ServiceState, accept: ServiceControlAccept) -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: accept,
        exit_code: ServiceExitCode::Win32(0),
        checkpoint: 0,
        wait_hint: Duration::default(),
        process_id: None,
    }
}

fn run() -> Result<()> {
    let config_path = CONFIG_PATH.get().cloned().unwrap_or_else(crate::config::default_config_path);
    let cfg = Config::load(&config_path)?;
    crate::init_logging(&cfg.paths.log_file, false);
    log::info!("killjoy-agent {} (service)", env!("CARGO_PKG_VERSION"));

    let stop = Arc::new(AtomicBool::new(false));
    let locked = Arc::new(AtomicBool::new(false));
    let (stop_tx, stop_rx) = mpsc::channel::<()>();

    let locked_for_handler = locked.clone();
    let handler = move |control: ServiceControl| -> ServiceControlHandlerResult {
        match control {
            ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
            ServiceControl::Stop => {
                if locked_for_handler.load(Ordering::SeqCst) {
                    log::warn!("service STOP refused: LOCKED");
                    return ServiceControlHandlerResult::Other(ERROR_ACCESS_DENIED);
                }
                let _ = stop_tx.send(());
                ServiceControlHandlerResult::NoError
            }
            ServiceControl::Shutdown => {
                let _ = stop_tx.send(());
                ServiceControlHandlerResult::NoError
            }
            _ => ServiceControlHandlerResult::NotImplemented,
        }
    };
    let handle = service_control_handler::register(SERVICE_NAME, handler)?;
    handle.set_service_status(status(
        ServiceState::Running,
        ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN,
    ))?;

    let worker = {
        let (stop, locked) = (stop.clone(), locked.clone());
        std::thread::spawn(move || agent::run(cfg, stop, locked))
    };

    let _ = stop_rx.recv();
    stop.store(true, Ordering::SeqCst);
    let outcome = worker.join().map_err(|_| anyhow!("agent thread panicked"));

    handle.set_service_status(status(ServiceState::Stopped, ServiceControlAccept::empty()))?;
    outcome?
}
