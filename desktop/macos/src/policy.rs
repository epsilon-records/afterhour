//! URL and navigation policy for the embedded WKWebView.

/// Decision for a requested navigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationDecision {
    /// Load inside the native WKWebView.
    Allow,
    /// Open with the default macOS browser/handler and cancel in the web view.
    OpenExternal,
    /// Block entirely.
    Block,
}

/// Hosts that may load inside the app. Afterhour and Clerk/Epsilon auth domains.
const ALLOWED_EXACT_HOSTS: &[&str] = &["afterhour.party", "epsilonkit.id"];
const ALLOWED_SUFFIXES: &[&str] = &[
    ".afterhour.party",
    ".epsilonkit.id",
    ".clerk.accounts.dev",
    ".clerk.com",
    ".accounts.clerk.dev",
];

/// Extract lowercase host from an authority, stripping userinfo and port.
fn parse_host(authority: &str) -> Option<String> {
    let host_port = authority.rsplit('@').next()?;
    if host_port.is_empty() {
        return None;
    }
    let host = if host_port.starts_with('[') {
        let end = host_port.find(']')?;
        &host_port[..=end]
    } else {
        host_port.split(':').next()?
    };
    if host.is_empty() {
        return None;
    }
    Some(host.trim_end_matches('.').to_ascii_lowercase())
}

/// Parse scheme and host from a URL without relying on a browser/network stack.
fn split_url(url: &str) -> Option<(String, Option<String>)> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let colon = trimmed.find(':')?;
    let scheme = trimmed[..colon].to_ascii_lowercase();
    if !scheme
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.')
    {
        return None;
    }
    let rest = &trimmed[colon + 1..];
    if let Some(after_slashes) = rest.strip_prefix("//") {
        let authority = after_slashes
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default();
        let host = parse_host(authority)?;
        Some((scheme, Some(host)))
    } else {
        Some((scheme, None))
    }
}

/// Whether a host belongs to an allowed Afterhour/Clerk authentication domain.
pub fn is_allowed_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    ALLOWED_EXACT_HOSTS.contains(&host.as_str())
        || ALLOWED_SUFFIXES.iter().any(|suffix| host.ends_with(suffix))
        || host == "clerk.accounts.dev"
        || host == "accounts.clerk.dev"
        || host == "clerk.com"
}

/// Decide how a navigation request should be handled.
pub fn classify_url(url: &str) -> NavigationDecision {
    let Some((scheme, host)) = split_url(url) else {
        return NavigationDecision::Block;
    };
    if scheme == "about" && url.trim().eq_ignore_ascii_case("about:blank") {
        return NavigationDecision::Allow;
    }
    if scheme == "https" || scheme == "http" {
        let Some(host) = host else {
            return NavigationDecision::Block;
        };
        if scheme == "https" && is_allowed_host(&host) {
            return NavigationDecision::Allow;
        }
        return NavigationDecision::OpenExternal;
    }
    if matches!(scheme.as_str(), "mailto" | "tel" | "sms") {
        return NavigationDecision::OpenExternal;
    }
    NavigationDecision::Block
}

/// Whether a link that asks for a new window should load in the main window instead.
///
/// Blank windows are left out: loading `about:blank` would replace the current page with nothing.
pub fn loads_new_window_in_app(url: &str) -> bool {
    classify_url(url) == NavigationDecision::Allow && !url.trim().starts_with("about:")
}

/// The provider name if a URL is where Google, GitHub or Discord sign-in starts.
///
/// These pages must not load in the web view (Google refuses embedded web views), and opening them
/// in the browser cannot sign the app in, because the sign-in cookies stay in the app.
pub fn sign_in_provider(url: &str) -> Option<&'static str> {
    let (scheme, host) = split_url(url)?;
    if scheme != "https" {
        return None;
    }
    let after_scheme = url.trim().split_once("//")?.1;
    let path = after_scheme
        .split(['?', '#'])
        .next()
        .and_then(|rest| rest.find('/').map(|slash| &rest[slash..]))
        .unwrap_or("/");
    match host?.as_str() {
        "accounts.google.com" if path.contains("/oauth2/") => Some("Google"),
        "github.com" if path.starts_with("/login/oauth/") => Some("GitHub"),
        "discord.com" if path.starts_with("/oauth2/") || path.starts_with("/api/oauth2/") => {
            Some("Discord")
        }
        _ => None,
    }
}

/// Whether a URL should be opened in the system default browser.
#[allow(dead_code)]
pub fn should_open_externally(url: &str) -> bool {
    classify_url(url) == NavigationDecision::OpenExternal
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_afterhour_and_subdomains() {
        assert_eq!(
            classify_url("https://afterhour.party/"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_url("https://www.afterhour.party/@alice"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_url("https://clerk.epsilonkit.id/v1/client"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_url("https://social.epsilonkit.id/@alice"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_url("https://afterhour.party:443/discover"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_url("https://AFTERHOUR.PARTY./"),
            NavigationDecision::Allow
        );
    }

    #[test]
    fn opens_external_web_links_externally() {
        assert_eq!(
            classify_url("https://example.com/article"),
            NavigationDecision::OpenExternal
        );
        assert_eq!(
            classify_url("https://afterhour.party.evil.example/"),
            NavigationDecision::OpenExternal
        );
        assert_eq!(
            classify_url("https://notafterhour.party/"),
            NavigationDecision::OpenExternal
        );
        assert_eq!(
            classify_url("mailto:hello@epsilonrecords.com"),
            NavigationDecision::OpenExternal
        );
        assert_eq!(
            classify_url("http://afterhour.party/"),
            NavigationDecision::OpenExternal
        );
    }

    #[test]
    fn blocks_unknown_and_deceptive_schemes() {
        assert_eq!(
            classify_url("javascript:alert(1)"),
            NavigationDecision::Block
        );
        assert_eq!(
            classify_url("file:///etc/passwd"),
            NavigationDecision::Block
        );
        assert_eq!(
            classify_url("https://afterhour.party@evil.example/"),
            NavigationDecision::OpenExternal
        );
        assert_eq!(classify_url("not a url"), NavigationDecision::Block);
        assert_eq!(classify_url("about:blank"), NavigationDecision::Allow);
    }

    #[test]
    fn new_windows_load_afterhour_pages_only() {
        assert!(loads_new_window_in_app("https://afterhour.party/tracks/1"));
        assert!(loads_new_window_in_app(
            "https://accounts.epsilonkit.id/sign-in"
        ));
        assert!(!loads_new_window_in_app("https://example.com/"));
        assert!(!loads_new_window_in_app("about:blank"));
        assert!(!loads_new_window_in_app("javascript:alert(1)"));
    }

    #[test]
    fn recognises_provider_sign_in_but_not_ordinary_links() {
        for (url, provider) in [
            (
                "https://accounts.google.com/o/oauth2/auth?client_id=1",
                "Google",
            ),
            (
                "https://accounts.google.com/o/oauth2/v2/auth?client_id=1",
                "Google",
            ),
            (
                "https://github.com/login/oauth/authorize?client_id=1",
                "GitHub",
            ),
            (
                "https://discord.com/api/oauth2/authorize?client_id=1",
                "Discord",
            ),
            (
                "https://discord.com/oauth2/authorize?client_id=1",
                "Discord",
            ),
        ] {
            assert_eq!(sign_in_provider(url), Some(provider));
            assert_eq!(classify_url(url), NavigationDecision::OpenExternal);
        }
        for url in [
            "https://github.com/epsilon-records/afterhour",
            "https://discord.com/invite/abc",
            "https://github.com/a?next=/login/oauth/authorize",
            "https://github.com.evil.example/login/oauth/authorize",
            "http://github.com/login/oauth/authorize",
            "https://afterhour.party/login",
        ] {
            assert_eq!(sign_in_provider(url), None);
        }
    }

    #[test]
    fn helper_matches_classifier() {
        assert!(should_open_externally("https://example.com/"));
        assert!(!should_open_externally("https://afterhour.party/"));
    }
}
