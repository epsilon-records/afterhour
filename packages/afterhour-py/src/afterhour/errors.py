from __future__ import annotations

from typing import Any


class AfterhourError(Exception):
    """Raised when the Afterhour API returns a non-2xx HTTP response."""

    def __init__(
        self,
        message: str,
        status: int,
        retry_after_seconds: int | None = None,
        body: Any = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.retry_after_seconds = retry_after_seconds
        self.body = body

    def __str__(self) -> str:
        if self.retry_after_seconds is not None:
            return f"HTTP {self.status}: {self.message} (retry after {self.retry_after_seconds}s)"
        return f"HTTP {self.status}: {self.message}"
