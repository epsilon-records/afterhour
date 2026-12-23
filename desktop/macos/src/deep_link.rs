//! Deep-link parsing for the `afterhour://` URL scheme and direct web links.

/// Canonical production origin for the Afterhour web app.
pub const PRODUCTION_ORIGIN: &str = "https://afterhour.party";

/// Canonical home URL.
pub const HOME_URL: &str = "https://afterhour.party/";

/// Errors produced while parsing a deep link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeepLinkError {
    /// The input was empty or only whitespace.
    Empty,
    /// The scheme or host is not supported.
    UnsupportedScheme,
    /// The link contained unsafe characters or path traversal segments.
    Invalid,
}

/// Normalise a deep link into an `https://afterhour.party/...` URL.
///
/// Supported forms:
/// - `afterhour://@alice` -> `https://afterhour.party/@alice`
/// - `afterhour://tracks/123` -> `https://afterhour.party/tracks/123`
/// - `afterhour:///tracks/123` -> `https://afterhour.party/tracks/123`
/// - `https://afterhour.party/discover?tab=music` (kept on canonical origin)
pub fn parse_deep_link(input: &str) -> Result<String, DeepLinkError> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err(DeepLinkError::Empty);
    }
    if raw
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return Err(DeepLinkError::Invalid);
    }

    let lower = raw.to_ascii_lowercase();
    let path_and_suffix = if lower.starts_with("afterhour://") {
        let rest = &raw["afterhour://".len()..];
        // For custom URLs the first authority component is treated as the first
        // path segment, because `afterhour://@alice` has `@alice` as its host.
        let trimmed = rest.trim_start_matches('/');
        if trimmed.is_empty() {
            String::new()
        } else {
            format!("/{trimmed}")
        }
    } else if let Some(rest) = lower
        .strip_prefix("https://afterhour.party")
        .and_then(|_| raw.get("https://afterhour.party".len()..))
        .filter(|rest| {
            rest.is_empty()
                || rest.starts_with('/')
                || rest.starts_with('?')
                || rest.starts_with('#')
        })
    {
        if rest.is_empty() {
            String::new()
        } else {
            rest.to_string()
        }
    } else if let Some(rest) = lower
        .strip_prefix("http://afterhour.party")
        .and_then(|_| raw.get("http://afterhour.party".len()..))
        .filter(|rest| {
            rest.is_empty()
                || rest.starts_with('/')
                || rest.starts_with('?')
                || rest.starts_with('#')
        })
    {
        if rest.is_empty() {
            String::new()
        } else {
            rest.to_string()
        }
    } else {
        return Err(DeepLinkError::UnsupportedScheme);
    };

    // Keep only path/query/fragment; reject protocol-relative redirects and
    // parent traversal segments before constructing the canonical URL.
    if path_and_suffix.contains("//") && !path_and_suffix.starts_with("/@") {
        return Err(DeepLinkError::Invalid);
    }
    let path_only = path_and_suffix.split(['?', '#']).next().unwrap_or_default();
    if path_only
        .split('/')
        .any(|segment| segment == ".." || segment == ".")
    {
        return Err(DeepLinkError::Invalid);
    }
    if !path_and_suffix.starts_with('/') && !path_and_suffix.is_empty() {
        return Err(DeepLinkError::Invalid);
    }

    let normalised = if path_and_suffix.is_empty() {
        "/".to_string()
    } else {
        path_and_suffix
    };
    Ok(format!("{PRODUCTION_ORIGIN}{normalised}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_custom_scheme_profile_and_routes() {
        assert_eq!(
            parse_deep_link("afterhour://@alice").unwrap(),
            "https://afterhour.party/@alice"
        );
        assert_eq!(
            parse_deep_link("afterhour://tracks/123").unwrap(),
            "https://afterhour.party/tracks/123"
        );
        assert_eq!(
            parse_deep_link("afterhour:///rooms/live?x=1#top").unwrap(),
            "https://afterhour.party/rooms/live?x=1#top"
        );
        assert_eq!(
            parse_deep_link("afterhour://").unwrap(),
            "https://afterhour.party/"
        );
    }

    #[test]
    fn parses_direct_https_links() {
        assert_eq!(
            parse_deep_link("https://afterhour.party/discover?tab=music").unwrap(),
            "https://afterhour.party/discover?tab=music"
        );
        assert_eq!(
            parse_deep_link("https://afterhour.party").unwrap(),
            "https://afterhour.party/"
        );
    }

    #[test]
    fn rejects_other_hosts_and_unsafe_paths() {
        assert_eq!(
            parse_deep_link("https://evil.example/phish"),
            Err(DeepLinkError::UnsupportedScheme)
        );
        assert_eq!(
            parse_deep_link("https://afterhour.party.evil.example/"),
            Err(DeepLinkError::UnsupportedScheme)
        );
        assert_eq!(
            parse_deep_link("afterhour://../admin"),
            Err(DeepLinkError::Invalid)
        );
        assert_eq!(parse_deep_link("   "), Err(DeepLinkError::Empty));
        assert_eq!(
            parse_deep_link("javascript:alert(1)"),
            Err(DeepLinkError::UnsupportedScheme)
        );
    }
}
