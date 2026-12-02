//! Opt-in email reports (RULEBOOK-SPEC 4e). STUB: builds the report, does not send it.
//!
//! Recommended transport (SOFTWARE.md 12.4): a small cloud relay - one Supabase edge function
//! in front of Postmark or Resend. The agent POSTs {to, subject, text, attachments} over HTTPS
//! with the user's account token; the relay adds List-Unsubscribe headers and the one-click
//! unsubscribe link, and stores nothing but a delivery log. Reasons: deliverability (SPF/DKIM on
//! our domain), no mail password on the trader's PC, unsubscribe that works when the PC is off.
//! The user's own SMTP ("smtp" below, via the `lettre` crate) is the no-cloud alternative for
//! people who want nothing to leave their machine except to their own mail server.
//!
//! Nothing is sent, and nothing leaves the PC, unless `reports.enabled = true`. The partner
//! copy and the attachments are separate opt-ins. All default to off.

use crate::config::ReportsConfig;
use crate::state::Shared;

pub struct Report {
    pub to: Vec<String>,
    pub subject: String,
    pub text: String,
    /// (file name, bytes). Empty unless `attach = true`.
    pub attachments: Vec<(String, Vec<u8>)>,
}

fn recipients(cfg: &ReportsConfig) -> Vec<String> {
    let mut to = Vec::new();
    if !cfg.email.trim().is_empty() {
        to.push(cfg.email.trim().to_string());
    }
    // Separate opt-in, and never without the user's own address being set.
    if cfg.partner_copy && !cfg.partner_email.trim().is_empty() && !to.is_empty() {
        to.push(cfg.partner_email.trim().to_string());
    }
    to
}

/// Plain-text recap. Process first, P&L second; the user's own numbers only, no advice.
pub fn build(cfg: &ReportsConfig, shared: &Shared, day: &str, weekly: bool) -> Option<Report> {
    if !cfg.enabled || (weekly && !cfg.weekly) || (!weekly && !cfg.daily) {
        return None;
    }
    let to = recipients(cfg);
    if to.is_empty() {
        return None;
    }
    let s = shared.tracker.stats_json(day);
    let t = &s["today"];
    let mut text = String::new();
    if weekly {
        text.push_str(&format!("KILLJOY weekly report, week ending {day}\n\n"));
    } else {
        text.push_str(&format!("KILLJOY daily recap, {day}\n\n"));
        text.push_str(&format!(
            "Trades: {}   clean: {}   P&L: {}\nRules broken today: {}\n\n",
            t["trades"], t["compliant"], t["pnl"], t["violations"]
        ));
    }
    text.push_str(&format!(
        "Discipline score: {}   clean-day streak: {}\nClean trades: {}   broken trades: {}\n",
        s["discipline_score"], s["clean_day_streak"], s["good"]["clean_trades"], s["good"]["broken_trades"]
    ));
    text.push_str(&format!(
        "Average R, clean vs broken: {} vs {}\nP&L of rule-breaking trades so far: {}\n",
        s["good"]["avg_r_clean"], s["good"]["avg_r_broken"], s["cost_of_breaking"]["breaking_total_pnl"]
    ));
    text.push_str("\nThese are your own past results. They are not advice and not a forecast.\n");

    let mut attachments = Vec::new();
    if cfg.attach {
        attachments.push((format!("killjoy-{day}.csv"), crate::export::csv(shared).into_bytes()));
        if let Ok(bytes) = crate::export::xlsx(shared) {
            attachments.push((format!("killjoy-{day}.xlsx"), bytes));
        }
    }
    let subject = if weekly { format!("KILLJOY weekly report ({day})") } else { format!("KILLJOY daily recap ({day})") };
    Some(Report { to, subject, text, attachments })
}

/// STUB. Wire up one of:
///   "relay": HTTPS POST to cfg.relay_url with the account token (needs an HTTP client crate,
///            e.g. ureq with rustls; the body is the Report as JSON, attachments base64)
///   "smtp":  lettre::SmtpTransport with the user's server; password from the OS credential
///            store, never from killjoy.toml
pub fn send(cfg: &ReportsConfig, report: &Report) -> Result<(), String> {
    log::warn!(
        "email report NOT SENT (transport '{}' is a stub): '{}' to {} recipient(s), {} attachment(s)",
        cfg.transport,
        report.subject,
        report.to.len(),
        report.attachments.len()
    );
    Err("email transport not implemented".to_string())
}

/// Called by the agent when a trading day closes. Weekly goes out when the ISO week changed.
pub fn on_day_closed(cfg: &ReportsConfig, shared: &Shared, closed_day: &str, week_changed: bool) {
    for weekly in [false, true] {
        if weekly && !week_changed {
            continue;
        }
        if let Some(report) = build(cfg, shared, closed_day, weekly) {
            if let Err(e) = send(cfg, &report) {
                log::debug!("report: {e}");
            }
        }
    }
}
