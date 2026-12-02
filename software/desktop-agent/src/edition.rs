//! Which product this binary is. Decided at compile time (Cargo feature `free`), never by a
//! config file, so a full install cannot be talked into the weaker mode and back.
//!
//!   full  - needs a paired KILLJOY device; the device signs every unlock; every rule.
//!   free  - KILLJOY Free: no device, the lock is on-screen, at most FREE_MAX_RULES rules are
//!           switched on, the stats only look back FREE_HISTORY_DAYS days.

pub const FREE: bool = cfg!(feature = "free");
pub const FREE_MAX_RULES: u32 = 3;
pub const FREE_HISTORY_DAYS: i64 = 7;

/// First day (YYYY-MM-DD) the stats may include. Full edition: everything ("").
pub fn history_from(today: &str) -> String {
    if !FREE {
        return String::new();
    }
    chrono::NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .map(|d| (d - chrono::Duration::days(FREE_HISTORY_DAYS - 1)).format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

pub fn json() -> serde_json::Value {
    if FREE {
        serde_json::json!({"edition": "free", "max_rules": FREE_MAX_RULES, "history_days": FREE_HISTORY_DAYS, "device": false})
    } else {
        serde_json::json!({"edition": "full", "max_rules": null, "history_days": null, "device": true})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_window() {
        if FREE {
            assert_eq!(history_from("2026-12-02"), "2026-11-26");
        } else {
            assert_eq!(history_from("2026-12-02"), "");
        }
    }
}
