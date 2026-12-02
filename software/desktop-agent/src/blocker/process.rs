//! Process watchdog: terminate blocklisted executables while LOCKED.
//!
//! Known limits (see SOFTWARE.md): matching is by executable name, so a renamed copy of
//! terminal64.exe gets through. v1 should match on version-info / signer (e.g. "MetaQuotes")
//! and send WM_CLOSE first, falling back to TerminateProcess after ~3 s.
//!
//! macOS: apps are bundles and MetaTrader runs under Wine, so one name is not enough. A process
//! also answers to the name of every `.app` bundle its executable sits in ("MetaTrader 5" for
//! everything inside MetaTrader 5.app) and to any Windows `.exe` on its command line
//! (terminal64.exe started by a Wine loader).

use std::collections::HashSet;
use sysinfo::System;

pub struct ProcessWatchdog {
    sys: System,
    blocked: HashSet<String>,
}

/// Every name a process answers to, lower-case. Windows: the executable name only.
#[cfg(windows)]
fn names_of(proc_: &sysinfo::Process) -> Vec<String> {
    vec![proc_.name().to_lowercase()]
}

#[cfg(not(windows))]
fn names_of(proc_: &sysinfo::Process) -> Vec<String> {
    let exe = proc_.exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    unix_names(proc_.name(), &exe, proc_.cmd())
}

#[cfg(not(windows))]
fn unix_names(name: &str, exe: &str, cmd: &[String]) -> Vec<String> {
    let mut out = vec![name.to_lowercase()];
    let mut add = |n: String| {
        if !n.is_empty() && !out.contains(&n) {
            out.push(n);
        }
    };
    let parts: Vec<&str> = exe.split('/').filter(|p| !p.is_empty()).collect();
    if let Some(last) = parts.last() {
        add(last.to_lowercase());
    }
    for part in &parts {
        let lower = part.to_lowercase();
        if let Some(bundle) = lower.strip_suffix(".app") {
            add(bundle.to_string());
        }
    }
    for arg in cmd {
        let base = arg.rsplit(['/', '\\']).next().unwrap_or("").trim_matches('"').to_lowercase();
        if base.ends_with(".exe") {
            add(base);
        }
    }
    out
}

impl ProcessWatchdog {
    pub fn new(names: &[String]) -> Self {
        Self {
            sys: System::new(),
            blocked: names.iter().map(|n| n.to_lowercase()).collect(),
        }
    }

    #[cfg(windows)]
    fn refresh(&mut self) {
        self.sys.refresh_processes();
    }

    #[cfg(not(windows))]
    fn refresh(&mut self) {
        use sysinfo::{ProcessRefreshKind, UpdateKind};
        self.sys.refresh_processes_specifics(
            ProcessRefreshKind::new().with_exe(UpdateKind::OnlyIfNotSet).with_cmd(UpdateKind::OnlyIfNotSet),
        );
    }

    /// One pass over the process table. Returns what was killed, for the log.
    ///
    /// * `kill_blocklist` - kill everything on the blocklist (we are LOCKED).
    /// * `exempt`         - blocklisted names to spare for now (flatten window).
    /// * `extra`          - additionally kill these names once they have been running for
    ///                      `extra_min_age_s` (used for "MT5 running without the bridge EA").
    pub fn sweep(
        &mut self,
        kill_blocklist: bool,
        exempt: &HashSet<String>,
        extra: &HashSet<String>,
        extra_min_age_s: u64,
    ) -> Vec<String> {
        if !kill_blocklist && extra.is_empty() {
            return Vec::new();
        }
        self.refresh();
        let me = std::process::id();
        let mut killed = Vec::new();
        for (pid, proc_) in self.sys.processes() {
            if pid.as_u32() == me {
                continue;
            }
            let names = names_of(proc_);
            let hit = (kill_blocklist
                && names.iter().any(|n| self.blocked.contains(n))
                && !names.iter().any(|n| exempt.contains(n)))
                || (names.iter().any(|n| extra.contains(n)) && proc_.run_time() >= extra_min_age_s);
            if hit && proc_.kill() {
                killed.push(format!("{} (pid {pid})", names[0]));
            }
        }
        killed
    }
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::unix_names;

    #[test]
    fn mac_bundle_processes_answer_to_the_app_name() {
        let n = unix_names(
            "TradingView Helper",
            "/Applications/TradingView.app/Contents/Frameworks/TradingView Helper.app/Contents/MacOS/TradingView Helper",
            &[],
        );
        assert!(n.contains(&"tradingview".to_string()));
        assert!(n.contains(&"tradingview helper".to_string()));
    }

    #[test]
    fn wine_processes_answer_to_the_windows_exe() {
        let n = unix_names(
            "wine64-preloader",
            "/Applications/MetaTrader 5.app/Contents/SharedSupport/wine/bin/wine64-preloader",
            &["wine64-preloader".to_string(), r"C:\Program Files\MetaTrader 5\terminal64.exe".to_string()],
        );
        assert!(n.contains(&"terminal64.exe".to_string()));
        assert!(n.contains(&"metatrader 5".to_string()));
    }

    #[test]
    fn plain_arguments_are_not_names() {
        let n = unix_names("ls", "/bin/ls", &["ls".to_string(), "/Users/me/binance".to_string()]);
        assert_eq!(n, vec!["ls".to_string()]);
    }
}
