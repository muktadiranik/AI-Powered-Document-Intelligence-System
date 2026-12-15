"""Private service health and versioned capabilities; processing is a later milestone."""

import importlib
import secrets
import shutil
from collections.abc import Awaitable, Callable
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict

from document_processor.config import Settings, load_settings
from document_processor.logging import configure_logging, context
from document_processor.processing_api import processing_router, sandbox_available


class Capabilities(BaseModel):
    """Processing v1 capabilities; never claim extraction is already implemented."""

    model_config = ConfigDict(extra="forbid")
    contractVersion: Literal["1.0"] = "1.0"
    service: Literal["document-processor"] = "document-processor"
    processingImplemented: Literal[False] = False
    ocr: bool
    parsers: list[str]


class Readiness(BaseModel):
    """Readiness reports dependencies separately from liveness."""

    status: Literal["ready", "not_ready"]
    checks: dict[str, Literal["up", "down"]]


def runtime_checks() -> dict[str, Literal["up", "down"]]:
    """Check actual parser imports and Tesseract availability without database access."""
    checks: dict[str, Literal["up", "down"]] = {}
    for module in ["pandas", "openpyxl", "xlrd", "PIL", "pdfplumber", "pypdfium2"]:
        try:
            importlib.import_module(module)
            checks[module] = "up"
        except (ImportError, OSError):
            checks[module] = "down"
    checks["tesseract"] = "up" if shutil.which("tesseract") else "down"
    checks["sandbox"] = "up" if sandbox_available() else "down"
    return checks


def create_app(
    settings: Settings | None = None, checks: Callable[[], dict[str, Literal["up", "down"]]] = runtime_checks
) -> FastAPI:
    """Create the private API with dependency-injectable diagnostics for tests."""
    config = settings or load_settings()
    logger = configure_logging(config.log_level)
    app = FastAPI(title="Private Document Processor", version="0.1.0", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def correlation(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        identifiers: dict[str, str] = {}
        for header, name in [("x-request-id", "requestId"), ("x-document-id", "documentId"), ("x-job-id", "jobId")]:
            try:
                identifiers[name] = str(UUID(request.headers.get(header, "")))
            except ValueError:
                if name == "requestId":
                    identifiers[name] = str(uuid4())
        token = context.set(identifiers)
        try:
            response = await call_next(request)
            response.headers["x-request-id"] = identifiers["requestId"]
            logger.info("HTTP %s %s %s", request.method, request.url.path, response.status_code)
            return response
        finally:
            context.reset(token)

    def authorize(authorization: Annotated[str | None, Header()] = None) -> None:
        if not authorization or not secrets.compare_digest(
            authorization, f"Bearer {config.processor_service_token.get_secret_value()}"
        ):
            raise HTTPException(status_code=401, detail="Worker service authentication required")

    @app.get("/health/live")
    def live() -> dict[str, str]:
        return {"status": "alive"}

    @app.get("/health/ready")
    def ready(response: Response) -> Readiness:
        report = checks()
        status: Literal["ready", "not_ready"] = (
            "ready" if all(value == "up" for value in report.values()) else "not_ready"
        )
        response.status_code = 200 if status == "ready" else 503
        return Readiness(status=status, checks=report)

    router = APIRouter(prefix="/internal/v1", dependencies=[Depends(authorize)])

    @router.get("/capabilities")
    def capabilities() -> Capabilities:
        report = checks()
        if any(value != "up" for value in report.values()):
            raise HTTPException(status_code=503, detail="Processor dependencies are not ready")
        return Capabilities(
            ocr=report["tesseract"] == "up", parsers=["pdf", "jpeg", "png", "tiff", "xlsx", "xls", "csv"]
        )

    app.include_router(router)
    app.include_router(processing_router(config))
    return app
