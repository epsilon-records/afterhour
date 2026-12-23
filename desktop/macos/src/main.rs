//! Afterhour desktop — native macOS shell.
//!
//! Built directly on AppKit and WebKit through `objc2`, with no Electron,
//! Tauri, Rune or cross-platform webview shell.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

mod deep_link;
mod policy;
mod user_agent;

#[cfg(target_os = "macos")]
mod app;

fn main() {
    #[cfg(target_os = "macos")]
    {
        app::run();
    }

    #[cfg(not(target_os = "macos"))]
    {
        eprintln!("Afterhour desktop is a native macOS application.");
        std::process::exit(1);
    }
}
