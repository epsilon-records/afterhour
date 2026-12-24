use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AfterhourError {
    pub status: Option<u16>,
    pub message: String,
    pub retry_after_seconds: Option<u64>,
}

impl AfterhourError {
    pub fn http(status: u16, message: impl Into<String>, retry_after_seconds: Option<u64>) -> Self {
        Self {
            status: Some(status),
            message: message.into(),
            retry_after_seconds,
        }
    }

    pub fn transport(message: impl Into<String>) -> Self {
        Self {
            status: None,
            message: message.into(),
            retry_after_seconds: None,
        }
    }
}

impl fmt::Display for AfterhourError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.status, self.retry_after_seconds) {
            (Some(status), Some(retry)) => {
                write!(f, "HTTP {status}: {} (retry after {retry}s)", self.message)
            }
            (Some(status), None) => write!(f, "HTTP {status}: {}", self.message),
            (None, _) => write!(f, "{}", self.message),
        }
    }
}

impl std::error::Error for AfterhourError {}
