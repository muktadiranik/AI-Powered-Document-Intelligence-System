"""Content-free JSON logs with request, document and job correlation."""

import json
import logging
import re
from contextvars import ContextVar
from datetime import UTC, datetime

context: ContextVar[dict[str, str] | None] = ContextVar("log_context", default=None)


class JsonFormatter(logging.Formatter):
    """Emit operational metadata without request bodies or credentials."""

    def format(self, record: logging.LogRecord) -> str:
        """Serialize an allowlisted log record."""
        return json.dumps(
            {
                "time": datetime.now(UTC).isoformat(),
                "service": "document-processor",
                "level": record.levelname,
                "message": re.sub(r"(?:https?|postgres(?:ql)?|rediss?)://\S+", "[REDACTED_URL]", record.getMessage()),
                **(context.get() or {}),
            }
        )


def configure_logging(level: str) -> logging.Logger:
    """Configure one JSON handler for application events."""
    logger = logging.getLogger("document_processor")
    # Signed storage query parameters must not reach third-party HTTP debug logs.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    logger.handlers.clear()
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    logger.addHandler(handler)
    logger.setLevel(level.upper())
    logger.propagate = False
    return logger
