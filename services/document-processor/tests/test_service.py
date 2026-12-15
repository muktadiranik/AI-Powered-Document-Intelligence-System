"""Private contract, fail-closed identity and readiness behavior."""

import json
from pathlib import Path
from typing import Literal

from fastapi.testclient import TestClient
from jsonschema import validate
from pydantic import SecretStr

from document_processor.config import Settings
from document_processor.main import create_app

TOKEN = "test-service-token-that-is-long-enough"


def healthy() -> dict[str, Literal["up", "down"]]:
    return {"tesseract": "up", "pandas": "up"}


def test_service_auth_and_contract() -> None:
    client = TestClient(create_app(Settings(processor_service_token=SecretStr(TOKEN)), healthy))
    assert client.get("/health/live").status_code == 200
    assert client.get("/internal/v1/capabilities").status_code == 401
    assert client.get("/internal/v1/capabilities", headers={"authorization": "Bearer wrong"}).status_code == 401
    response = client.get("/internal/v1/capabilities", headers={"authorization": f"Bearer {TOKEN}"})
    assert response.status_code == 200
    schema = Path(__file__).resolve().parents[3] / "packages/contracts/processing/v1/capabilities.schema.json"
    validate(response.json(), json.loads(schema.read_text(encoding="utf-8")))
    assert response.json()["processingImplemented"] is False


def test_unavailable_dependencies_fail_readiness() -> None:
    client = TestClient(create_app(Settings(processor_service_token=SecretStr(TOKEN)), lambda: {"tesseract": "down"}))
    assert client.get("/health/live").status_code == 200
    assert client.get("/health/ready").status_code == 503
    assert client.get("/internal/v1/capabilities", headers={"authorization": f"Bearer {TOKEN}"}).status_code == 503
