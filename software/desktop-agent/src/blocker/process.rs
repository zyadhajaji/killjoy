//! Process watchdog: terminate blocklisted executables while LOCKED.
//!
//! Known limits (see SOFTWARE.md): matching is by executable name, so a renamed copy of
//! terminal64.exe gets through. v1 should match on version-info / signer (e.g. "MetaQuotes")
//! and send WM_CLOSE first, falling back to TerminateProcess after ~3 s.

use std::collections::HashSet;
use sysinfo::System;

pub struct ProcessWatchdog {
    sys: System,
    blocked: HashSet<String>,
}

impl ProcessWatchdog {
    pub fn new(names: &[String]) -> Self {
        Self {
            sys: System::new(),
            blocked: names.iter().map(|n| n.to_lowercase()).collect(),
        }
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
        self.sys.refresh_processes();
        let me = std::process::id();
        let mut killed = Vec::new();
        for (pid, proc_) in self.sys.processes() {
            if pid.as_u32() == me {
                continue;
            }
            let name = proc_.name().to_lowercase();
            let hit = (kill_blocklist && self.blocked.contains(&name) && !exempt.contains(&name))
                || (extra.contains(&name) && proc_.run_time() >= extra_min_age_s);
            if hit && proc_.kill() {
                killed.push(format!("{name} (pid {pid})"));
            }
        }
        killed
    }
}
