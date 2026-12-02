//! Your data, exportable (RULEBOOK-SPEC 4e): CSV, XLSX, JSON.
//! NOT COMPILED OR TESTED - the rust_xlsxwriter calls in particular.
//!
//!   GET /v1/export?fmt=csv    one row per trade
//!   GET /v1/export?fmt=xlsx   sheets: Trades, Days, Violations, Journal, Summary
//!   GET /v1/export?fmt=json   everything
//!
//! One table model feeds both CSV and XLSX so they cannot drift apart.

use crate::state::{Shared, JOURNAL_FILE};
use crate::tracker::TradeRec;
use crate::vault;
use serde_json::Value;
use std::collections::BTreeMap;

pub enum Cell {
    S(String),
    N(f64),
}

pub struct Table {
    pub name: &'static str,
    pub header: Vec<&'static str>,
    pub rows: Vec<Vec<Cell>>,
}

fn s(v: impl Into<String>) -> Cell {
    Cell::S(v.into())
}

fn time(ts: i64) -> String {
    chrono::DateTime::from_timestamp(ts, 0).map(|d| d.format("%Y-%m-%d %H:%M:%S").to_string()).unwrap_or_default()
}

fn journal(shared: &Shared) -> Vec<Value> {
    vault::read_lines(&shared.data_dir.join(JOURNAL_FILE)).iter().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

fn trades_table(shared: &Shared, journal: &[Value]) -> Table {
    // Journal entries are written at the unlock ritual, not per trade: attach the day's entries.
    let mut by_day: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for j in journal {
        let day = time(j["ts"].as_i64().unwrap_or(0)).chars().take(10).collect::<String>();
        by_day.entry(day).or_default().push(j["text"].as_str().unwrap_or("").to_string());
    }
    let row = |t: &TradeRec| -> Vec<Cell> {
        vec![
            s(time(t.ts)),
            s(t.day.clone()),
            s(t.account.clone()),
            s(t.symbol.clone()),
            s(t.side.clone()),
            Cell::N(t.lots),
            Cell::N(t.entry),
            Cell::N(t.exit),
            Cell::N(t.sl),
            Cell::N(t.tp),
            t.r().map_or(s(""), |r| Cell::N((r * 100.0).round() / 100.0)),
            Cell::N(t.pnl),
            Cell::N(f64::from(t.checked)),
            s(if t.clean() { "clean" } else { "broken" }),
            s(t.rules.join(" ")),
            s(t.tag.clone()),
            s(by_day.get(&t.day).map(|v| v.join(" | ")).unwrap_or_default()),
        ]
    };
    Table {
        name: "Trades",
        header: vec![
            "time_utc", "trading_day", "account", "symbol", "side", "size", "entry", "exit", "sl", "tp", "r", "pnl",
            "rules_checked", "clean_or_broken", "violated_rules", "setup_tag", "journal",
        ],
        rows: shared.tracker.trades.iter().map(row).collect(),
    }
}

fn days_table(shared: &Shared) -> Table {
    // day -> (trades, clean trades, pnl, trade-rule violations)
    let mut days: BTreeMap<&str, (f64, f64, f64, f64)> = BTreeMap::new();
    for t in &shared.tracker.trades {
        let e = days.entry(t.day.as_str()).or_default();
        e.0 += 1.0;
        e.1 += if t.clean() { 1.0 } else { 0.0 };
        e.2 += t.pnl;
    }
    for v in shared.tracker.viols.iter().filter(|v| v.kind == "trade") {
        days.entry(v.day.as_str()).or_default().3 += 1.0;
    }
    let rows = days
        .iter()
        .map(|(day, (n, clean, pnl, viol))| {
            let score = if *n > 0.0 { (clean / n * 100.0).round() } else { 100.0 };
            vec![
                s(*day),
                Cell::N(*n),
                Cell::N(*clean),
                Cell::N((pnl * 100.0).round() / 100.0),
                Cell::N(*viol),
                Cell::N(score),
                s(if *viol == 0.0 { "clean" } else { "broken" }),
            ]
        })
        .collect();
    Table {
        name: "Days",
        header: vec!["trading_day", "trades", "clean_trades", "pnl", "violations", "clean_trade_pct", "clean_or_broken"],
        rows,
    }
}

fn violations_table(shared: &Shared) -> Table {
    Table {
        name: "Violations",
        header: vec!["time_utc", "trading_day", "account", "kind", "rule", "symbol", "ticket", "action"],
        rows: shared
            .tracker
            .viols
            .iter()
            .map(|v| {
                vec![
                    s(time(v.ts)),
                    s(v.day.clone()),
                    s(v.account.clone()),
                    s(v.kind.clone()),
                    s(v.rule.clone()),
                    s(v.symbol.clone()),
                    s(v.ticket.to_string()),
                    s(v.action.clone()),
                ]
            })
            .collect(),
    }
}

fn journal_table(journal: &[Value]) -> Table {
    Table {
        name: "Journal",
        header: vec!["time_utc", "lock_reason", "text"],
        rows: journal
            .iter()
            .map(|j| {
                vec![
                    s(time(j["ts"].as_i64().unwrap_or(0))),
                    s(j["device_reason"].as_str().unwrap_or("")),
                    s(j["text"].as_str().unwrap_or("")),
                ]
            })
            .collect(),
    }
}

fn summary_table(shared: &Shared) -> Table {
    let st = shared.tracker.stats_json(&shared.today);
    let mut rows: Vec<Vec<Cell>> = Vec::new();
    let mut add = |label: &str, v: &Value| {
        let cell = match v.as_f64() {
            Some(n) => Cell::N(n),
            None if v.is_null() => s(""),
            None => s(v.to_string()),
        };
        rows.push(vec![s(label), cell]);
    };
    add("Discipline score", &st["discipline_score"]);
    add("Clean-day streak", &st["clean_day_streak"]);
    add("Longest clean-day streak", &st["good"]["personal_bests"]["longest_clean_streak"]);
    add("Trades", &st["trades"]["total"]);
    add("Clean trades", &st["good"]["clean_trades"]);
    add("Broken trades", &st["good"]["broken_trades"]);
    add("Average R, clean trades", &st["good"]["avg_r_clean"]);
    add("Average R, broken trades", &st["good"]["avg_r_broken"]);
    add("P&L, clean trades", &st["cost_of_breaking"]["compliant"]["pnl"]);
    add("P&L, broken trades (cost of breaking rules)", &st["cost_of_breaking"]["breaking"]["pnl"]);
    add("Average P&L gap, clean minus broken", &st["cost_of_breaking"]["avg_pnl_gap"]);
    add("Trading days", &st["days"]["total"]);
    add("Clean days", &st["days"]["clean"]);
    rows.push(vec![s("Note"), s("Your own past results. Not advice, not a forecast.")]);
    Table { name: "Summary", header: vec!["metric", "value"], rows }
}

pub fn tables(shared: &Shared) -> Vec<Table> {
    let journal = journal(shared);
    vec![
        trades_table(shared, &journal),
        days_table(shared),
        violations_table(shared),
        journal_table(&journal),
        summary_table(shared),
    ]
}

/// RFC 4180 quoting, plus a guard against spreadsheet formula injection: tags and journal
/// text are user-typed and the file will be opened in Excel.
fn csv_field(cell: &Cell) -> String {
    match cell {
        Cell::N(n) => format!("{n}"),
        Cell::S(text) => {
            let mut t = text.replace('\r', " ");
            if t.starts_with(['=', '+', '-', '@']) {
                t.insert(0, '\'');
            }
            if t.contains([',', '"', '\n']) {
                format!("\"{}\"", t.replace('"', "\"\""))
            } else {
                t
            }
        }
    }
}

/// CSV: one row per trade.
pub fn csv(shared: &Shared) -> String {
    let journal = journal(shared);
    let table = trades_table(shared, &journal);
    let mut out = table.header.join(",");
    out.push_str("\r\n");
    for row in &table.rows {
        out.push_str(&row.iter().map(csv_field).collect::<Vec<_>>().join(","));
        out.push_str("\r\n");
    }
    out
}

/// XLSX with the five sheets.
pub fn xlsx(shared: &Shared) -> Result<Vec<u8>, String> {
    use rust_xlsxwriter::Workbook;
    let mut workbook = Workbook::new();
    for table in tables(shared) {
        let sheet = workbook.add_worksheet();
        sheet.set_name(table.name).map_err(|e| e.to_string())?;
        for (c, title) in table.header.iter().enumerate() {
            sheet.write_string(0, c as u16, *title).map_err(|e| e.to_string())?;
        }
        for (r, row) in table.rows.iter().enumerate() {
            for (c, cell) in row.iter().enumerate() {
                let (r, c) = (r as u32 + 1, c as u16);
                match cell {
                    Cell::N(n) => sheet.write_number(r, c, *n).map_err(|e| e.to_string())?,
                    // write_string never interprets a leading '=' as a formula.
                    Cell::S(text) => sheet.write_string(r, c, text.as_str()).map_err(|e| e.to_string())?,
                };
            }
        }
    }
    workbook.save_to_buffer().map_err(|e| e.to_string())
}

/// JSON: everything the agent holds about the user's trading.
pub fn json(shared: &Shared) -> String {
    serde_json::json!({
        "exported_unix": chrono::Utc::now().timestamp(),
        "rulebook": shared.rulebook,
        "trades": shared.tracker.trades,
        "violations": shared.tracker.viols,
        "honour": shared.tracker.honour,
        "journal": journal(shared),
        "stats": shared.tracker.stats_json(&shared.today),
        "events": shared.events,
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_quotes_and_defuses_formulas() {
        assert_eq!(csv_field(&Cell::N(1.5)), "1.5");
        assert_eq!(csv_field(&s("plain")), "plain");
        assert_eq!(csv_field(&s("a,b")), "\"a,b\"");
        assert_eq!(csv_field(&s("say \"hi\"")), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_field(&s("=HYPERLINK(1)")), "'=HYPERLINK(1)");
    }
}
