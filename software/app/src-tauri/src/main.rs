//! KILLJOY Free, the desktop app. Unprivileged: it only shows things and talks to the agent.
//! The agent service (software/desktop-agent, built with `--features free`; a Windows service,
//! a LaunchDaemon on macOS) does the locking:
//! it closes trading apps and blocks trading sites. Closing this window changes nothing.
//!
//! The web UI (../ui) never sees the bridge token. It calls `agent`, which adds the token to
//! POST bodies and forwards the request to the agent's loopback HTTP bridge.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const DEFAULT_ADDR: &str = "127.0.0.1:47600";

fn config_path() -> PathBuf {
    if let Ok(p) = std::env::var("KILLJOY_CONFIG") {
        return PathBuf::from(p);
    }
    if cfg!(windows) {
        PathBuf::from(r"C:\ProgramData\Killjoy\killjoy.toml")
    } else {
        PathBuf::from("/Library/Application Support/Killjoy/killjoy.toml")
    }
}

/// (http_addr, token) from the agent's config. The folder is readable by Users, writable by admins.
fn bridge() -> (String, String) {
    let text = std::fs::read_to_string(config_path()).unwrap_or_default();
    let v: toml::Value = text.parse().unwrap_or(toml::Value::Table(Default::default()));
    let b = v.get("bridge");
    let get = |k: &str| b.and_then(|b| b.get(k)).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let addr = get("http_addr");
    (if addr.is_empty() { DEFAULT_ADDR.to_string() } else { addr }, get("token"))
}

#[derive(Serialize)]
struct Reply {
    status: u16,
    body: String,
}

/// Minimal HTTP/1.1 client for the loopback bridge (tiny_http sends Content-Length, or closes).
fn http(addr: &str, method: &str, path: &str, token: &str, body: &str) -> Result<Reply, String> {
    let sock = addr.parse().map_err(|e| format!("bad bridge address {addr}: {e}"))?;
    let mut s = TcpStream::connect_timeout(&sock, Duration::from_millis(800)).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(5))).ok();
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\nContent-Type: application/json\r\nX-Killjoy-Token: {token}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    let _ = s.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw);
    let (head, rest) = text.split_once("\r\n\r\n").ok_or("bad response")?;
    let status = head.split_whitespace().nth(1).and_then(|c| c.parse().ok()).ok_or("bad status")?;
    let chunked = head.lines().any(|l| l.to_ascii_lowercase().starts_with("transfer-encoding: chunked"));
    let body = if chunked { dechunk(rest) } else { rest.to_string() };
    Ok(Reply { status, body })
}

fn dechunk(mut s: &str) -> String {
    let mut out = String::new();
    while let Some((size, rest)) = s.split_once("\r\n") {
        let n = usize::from_str_radix(size.trim(), 16).unwrap_or(0);
        if n == 0 || rest.len() < n {
            break;
        }
        out.push_str(&rest[..n]);
        s = rest[n..].trim_start_matches("\r\n");
    }
    out
}

/// The UI's only way to the agent. Paths are limited to the bridge API.
#[tauri::command]
fn agent(method: String, path: String, body: Option<String>) -> Result<Reply, String> {
    if !path.starts_with("/v1/") || path.contains("..") || path.contains(' ') {
        return Err("path not allowed".into());
    }
    let method = match method.as_str() {
        "GET" | "POST" => method,
        _ => return Err("method not allowed".into()),
    };
    let (addr, token) = bridge();
    let body = match body {
        Some(b) if method == "POST" => {
            let mut v: serde_json::Value = serde_json::from_str(&b).map_err(|e| e.to_string())?;
            if let Some(o) = v.as_object_mut() {
                o.insert("token".into(), token.clone().into());
            }
            v.to_string()
        }
        _ => String::new(),
    };
    http(&addr, &method, &path, &token, &body)
}

/// Shown on the Connect screen so the user can paste it into the MT5 bridge's inputs.
#[tauri::command]
fn bridge_token() -> String {
    bridge().1
}

/// The lock screen (ui/lock) in its own always-on-top window. It does not cover the whole
/// PC: the agent already closed the trading apps; this is the "you broke it" moment.
#[tauri::command]
fn show_lock(app: AppHandle, query: String) -> Result<(), String> {
    let url = format!("lock/index.html?{query}");
    if let Some(w) = app.get_webview_window("lock") {
        let _ = w.eval(&format!("location.replace({})", serde_json::to_string(&url).unwrap_or_default()));
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "lock", WebviewUrl::App(url.into()))
        .title("KILLJOY · LOCKED")
        .inner_size(980.0, 700.0)
        .center()
        .always_on_top(true)
        .resizable(true)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Open Explorer (Finder on macOS) on a bundled file (the MT5 bridge) so the user can drag it
/// into MT5.
#[tauri::command]
fn reveal(app: AppHandle, what: String) -> Result<(), String> {
    let rel = match what.as_str() {
        "ea" => "mt5/KilljoyBridge.mq5",
        _ => return Err("unknown".into()),
    };
    let p = app.path().resource_dir().map_err(|e| e.to_string())?.join(rel);
    #[cfg(windows)]
    {
        std::process::Command::new("explorer").arg(format!("/select,{}", p.display())).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg("-R").arg(&p).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = p;
    }
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn main() {
    let builder = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![agent, bridge_token, show_lock, reveal])
        .setup(|app| {
            let open = MenuItem::with_id(app, "open", "Open KILLJOY", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit (the lock keeps running)", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().ok_or("no icon")?)
                .tooltip("KILLJOY Free")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        // Closing the main window hides it to the tray, so the "a rule just locked" pop-up can still appear.
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                if w.label() == "main" {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        });

    #[cfg(not(target_os = "macos"))]
    builder.run(tauri::generate_context!()).expect("error while running KILLJOY");

    // macOS: clicking the Dock icon brings the hidden window back.
    #[cfg(target_os = "macos")]
    builder
        .build(tauri::generate_context!())
        .expect("error while running KILLJOY")
        .run(|app, event| {
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main(app);
            }
        });
}
