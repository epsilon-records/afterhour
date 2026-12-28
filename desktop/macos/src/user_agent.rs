//! User-Agent suffix appended to WebKit's default desktop Safari User-Agent.

/// Marketing/product name shown in the native UI.
pub const APP_NAME: &str = "Afterhour";

/// Native shell version.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Suffix appended to the WebKit User-Agent via `applicationNameForUserAgent`.
///
/// Keeping WebKit's default browser User-Agent prefix and appending this suffix
/// lets the web app keep normal browser compatibility while allowing the server
/// to recognise traffic coming from the native macOS shell.
pub fn user_agent_suffix() -> String {
    format!("AfterhourDesktop/{} (Rust; macOS)", APP_VERSION)
}

/// Value assigned to `WKWebViewConfiguration.applicationNameForUserAgent`.
pub fn application_name_for_user_agent() -> String {
    user_agent_suffix()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suffix_identifies_native_rust_macos_shell() {
        let suffix = user_agent_suffix();
        assert_eq!(
            suffix,
            format!(
                "AfterhourDesktop/{} (Rust; macOS)",
                env!("CARGO_PKG_VERSION")
            )
        );
        assert!(suffix.starts_with("AfterhourDesktop/"));
        assert!(suffix.contains("Rust"));
        assert!(suffix.contains("macOS"));
        assert!(!suffix.contains("Electron"));
        assert!(!suffix.contains("Tauri"));
    }

    #[test]
    fn configuration_value_matches_documented_suffix() {
        assert_eq!(application_name_for_user_agent(), user_agent_suffix());
    }
}
