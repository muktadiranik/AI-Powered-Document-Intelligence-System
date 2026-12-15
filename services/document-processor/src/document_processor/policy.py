"""Stable error reasons shared by format adapters."""


class ProcessingError(Exception):
    """Public processing reason that contains no native traceback or source text."""

    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable


def require(condition: bool, message: str) -> None:
    """Fail explicitly instead of truncating source observations."""
    if not condition:
        raise ProcessingError("LIMIT_EXCEEDED", message)
