//! Hosts-file website block. Our entries live between two marker lines; everything else
//! in the file is left untouched.
//!
//! Known limits (see SOFTWARE.md): no wildcards, tabs that are already open keep their
//! websocket alive, some AV products guard the hosts file. The browser extension is the real
//! website block; this is the layer that still works when the extension is removed.

use anyhow::{Context, Result};
use std::path::Path;
use std::process::Command;

const BEGIN: &str = "# >>> KILLJOY BLOCK BEGIN (managed by the KILLJOY agent, rewritten automatically)";
const END: &str = "# <<< KILLJOY BLOCK END";

/// The block we want in the file while locked.
pub fn render(domains: &[String]) -> String {
    let mut names: Vec<String> = Vec::new();
    for d in domains {
        let d = d.trim().to_lowercase();
        if d.is_empty() || d.contains(char::is_whitespace) {
            continue;
        }
        if !names.contains(&d) {
            names.push(d.clone());
        }
        // Bare domain: also block the www. host.
        if d.matches('.').count() == 1 {
            let www = format!("www.{d}");
            if !names.contains(&www) {
                names.push(www);
            }
        }
    }
    let mut out = String::new();
    out.push_str(BEGIN);
    out.push_str("\r\n");
    for n in &names {
        out.push_str(&format!("0.0.0.0 {n}\r\n:: {n}\r\n"));
    }
    out.push_str(END);
    out.push_str("\r\n");
    out
}

/// File content with our block removed.
pub fn strip(content: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for line in content.lines() {
        let t = line.trim();
        if t.starts_with("# >>> KILLJOY BLOCK BEGIN") {
            inside = true;
            continue;
        }
        if t.starts_with("# <<< KILLJOY BLOCK END") {
            inside = false;
            continue;
        }
        if !inside {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

fn read(path: &Path) -> String {
    std::fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
}

pub fn is_applied(path: &Path, domains: &[String]) -> bool {
    domains.is_empty() || read(path).contains(&render(domains))
}

pub fn apply(path: &Path, domains: &[String]) -> Result<()> {
    if domains.is_empty() {
        return Ok(());
    }
    let current = read(path);
    let wanted = format!("{}{}", strip(&current), render(domains));
    if wanted != current {
        std::fs::write(path, wanted).with_context(|| format!("writing {}", path.display()))?;
        flush_dns();
    }
    Ok(())
}

pub fn remove(path: &Path) -> Result<()> {
    let current = read(path);
    if !current.contains("# >>> KILLJOY BLOCK BEGIN") {
        return Ok(());
    }
    std::fs::write(path, strip(&current)).with_context(|| format!("writing {}", path.display()))?;
    flush_dns();
    Ok(())
}

fn flush_dns() {
    let result = if cfg!(windows) {
        Command::new("ipconfig").arg("/flushdns").output()
    } else {
        Command::new("dscacheutil").arg("-flushcache").output()
    };
    if let Err(e) = result {
        log::warn!("DNS flush failed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn render_adds_www_for_bare_domains_only() {
        let block = render(&["TradingView.com".to_string(), "app.ctrader.com".to_string()]);
        assert!(block.contains("0.0.0.0 tradingview.com\r\n"));
        assert!(block.contains("0.0.0.0 www.tradingview.com\r\n"));
        assert!(block.contains(":: app.ctrader.com\r\n"));
        assert!(!block.contains("www.app.ctrader.com"));
    }

    #[test]
    fn strip_removes_only_our_block() {
        let original = "127.0.0.1 localhost\r\n# mine\r\n10.0.0.2 nas\r\n";
        let with_block = format!("{original}{}", render(&["binance.com".to_string()]));
        assert_eq!(strip(&with_block), original);
        assert_eq!(strip(original), original);
    }

    #[test]
    fn apply_then_remove_roundtrips() {
        let path = std::env::temp_dir().join(format!("killjoy-hosts-test-{}", std::process::id()));
        std::fs::write(&path, "127.0.0.1 localhost\r\n").unwrap();
        let domains = vec!["bybit.com".to_string()];
        apply(&path, &domains).unwrap();
        assert!(is_applied(&path, &domains));
        apply(&path, &domains).unwrap(); // idempotent
        assert_eq!(read(&path).matches("KILLJOY BLOCK BEGIN").count(), 1);
        remove(&path).unwrap();
        assert_eq!(read(&path), "127.0.0.1 localhost\r\n");
        let _ = std::fs::remove_file(&path);
    }
}
