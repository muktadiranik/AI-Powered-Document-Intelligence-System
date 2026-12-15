"""Parser policy and private-boundary behavior using actual synthetic source files."""

import hashlib
import json
import time
import zipfile
from pathlib import Path
from uuid import uuid4

import jwt
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from jsonschema import validate
from pydantic import SecretStr, ValidationError

from document_processor.config import Settings
from document_processor.contracts import Limits, UnitOptions, UnitRequest
from document_processor.main import create_app
from document_processor.parsers import ProcessingError, check_zip, process_unit, write_result
from document_processor.processing_api import storage_url

FIXTURES = Path(__file__).resolve().parents[3] / "tests/fixtures"
TOKEN = "test-worker-signing-key-at-least-thirty-two-characters"


@pytest.fixture
def limits() -> Limits:
    return Limits(
        max_file_bytes=536870912,
        max_pages=1000,
        max_decompressed_bytes=536870912,
        max_zip_entries=10000,
        max_compression_ratio=200,
        max_rows=500000,
        max_columns=512,
        max_sheets=100,
        max_cells=5000000,
        rows_per_unit=500,
        max_pixels=40000000,
        max_artifact_bytes=2097152,
        max_cell_chars=32768,
        duration_ms=30000,
        memory_bytes=1073741824,
    )


def envelope(limits: Limits) -> dict:
    """Use deliberately inert signatures: no test can reach external storage."""
    org, doc, job, unit, attempt = (str(uuid4()) for _ in range(5))
    reference = {
        "bucket": "documents",
        "key": f"organizations/{org}/documents/{doc}/sources/{uuid4()}",
        "authorization": "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=60&X-Amz-Signature="
        + "a" * 64
        + "&versionId=version-1",
        "expiresAt": "2099-01-01T00:00:00Z",
    }
    return {
        "contractVersion": "2.0",
        "organizationId": org,
        "documentId": doc,
        "jobId": job,
        "unitId": unit,
        "attemptId": attempt,
        "idempotencyKey": unit,
        "format": "pdf",
        "source": {**reference, "versionId": "version-1", "sha256": "a" * 64, "byteLength": 100},
        "output": {
            **reference,
            "key": f"organizations/{org}/documents/{doc}/jobs/{job}/units/{unit}/attempts/{attempt}/result.json",
        },
        "options": UnitOptions(kind="probe").model_dump(by_alias=True),
        "limits": limits.model_dump(by_alias=True),
    }


@pytest.mark.parametrize(
    ("name", "fmt", "pages", "sheets"),
    [
        ("digital-invoice.pdf", "pdf", 1, 0),
        ("invoice.jpg", "jpeg", 1, 0),
        ("invoice.png", "png", 1, 0),
        ("two-frames.tiff", "tiff", 2, 0),
        ("two-sheets.xlsx", "xlsx", 0, 2),
        ("legacy.xls", "xls", 0, 1),
        ("transactions.csv", "csv", 0, 1),
    ],
)
def test_actual_structure(name: str, fmt: str, pages: int, sheets: int, limits: Limits) -> None:
    structure, _ = process_unit(FIXTURES / name, fmt, UnitOptions(kind="probe"), limits)
    assert structure["pageCount"] == pages
    assert len(structure["sheets"]) == sheets


def test_csv_logical_records_and_formula_evidence(tmp_path: Path, limits: Limits) -> None:
    path = tmp_path / "quoted.csv"
    path.write_bytes(b'name,total\n"multi\nline",105.00\nlast,9.00\n')
    structure, _ = process_unit(path, "csv", UnitOptions(kind="probe"), limits)
    assert structure["sheets"][0]["rows"] == 3
    chunk, _ = process_unit(path, "csv", UnitOptions(kind="csv_chunk", start_row=2, row_count=1), limits)
    assert len(chunk["rows"]) == 1
    assert chunk["rows"][0]["cells"][0]["raw"] == "multi\nline"
    cells, warnings_out = process_unit(
        FIXTURES / "two-sheets.xlsx", "xlsx", UnitOptions(kind="sheet_chunk", ordinal=2), limits
    )
    assert cells["rows"][0]["cells"][1]["address"] == "B1"
    assert cells["rows"][0]["cells"][1]["raw"] == "=1+1"
    assert any("NOT_RECALCULATED" in warning for warning in warnings_out)


def test_corruption_and_limits_fail_explicitly(tmp_path: Path, limits: Limits) -> None:
    with pytest.raises(ProcessingError, match="structure"):
        process_unit(FIXTURES / "corrupted.pdf", "pdf", UnitOptions(kind="probe"), limits)
    with pytest.raises(ProcessingError, match="frame limit"):
        process_unit(
            FIXTURES / "two-frames.tiff", "tiff", UnitOptions(kind="probe"), limits.model_copy(update={"max_pages": 1})
        )
    with pytest.raises(ProcessingError, match="configured size"):
        process_unit(FIXTURES / "transactions.csv", "csv", UnitOptions(kind="csv_chunk", row_count=501), limits)
    with pytest.raises(ProcessingError, match="output budget"):
        write_result(
            tmp_path / "oversized.json", {"text": "a" * 5000}, limits.model_copy(update={"max_artifact_bytes": 4096})
        )
    bomb = tmp_path / "bomb.xlsx"
    with zipfile.ZipFile(bomb, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/workbook.xml", "a" * 1000000)
    with pytest.raises(ProcessingError, match="compression ratio"):
        check_zip(bomb, limits)


def test_url_and_cross_tenant_sources_are_rejected(limits: Limits) -> None:
    value = envelope(limits)
    schema = FIXTURES.parents[1] / "packages/contracts/processing/v2/request.schema.json"
    validate(value, json.loads(schema.read_text(encoding="utf-8")))
    with pytest.raises(ValidationError):
        UnitRequest.model_validate({**value, "source": {"url": "http://169.254.169.254/metadata"}})
    parsed = UnitRequest.model_validate(value)
    config = Settings(processor_service_token=SecretStr(TOKEN))
    assert storage_url(parsed.source, parsed, config, False).startswith("http://minio:9000/documents/organizations/")
    with pytest.raises(HTTPException):
        storage_url(parsed.source.model_copy(update={"key": "organizations/other/secrets"}), parsed, config, False)
    with pytest.raises(HTTPException):
        storage_url(
            parsed.source.model_copy(
                update={"authorization": parsed.source.authorization + "&redirect=http://elsewhere"}
            ),
            parsed,
            config,
            False,
        )


def test_worker_jwt_is_body_bound_and_private(limits: Limits) -> None:
    value = envelope(limits)
    client = TestClient(create_app(Settings(processor_service_token=SecretStr(TOKEN)), lambda: {"test": "up"}))
    body = json.dumps(value)
    claims = {
        "sub": value["unitId"],
        "jti": value["attemptId"],
        "iss": "docintel-worker",
        "aud": "docintel-processor-v2",
        "iat": int(time.time()),
        "exp": int(time.time()) + 60,
        "bodySha256": hashlib.sha256(body.encode()).hexdigest(),
    }
    authorization = "Bearer " + jwt.encode(claims, TOKEN, algorithm="HS256")
    assert client.post("/internal/v2/units", content=body).status_code == 401
    assert (
        client.post("/internal/v2/units", content=body + " ", headers={"authorization": authorization}).status_code
        == 401
    )
    assert (
        client.post("/internal/v2/units", content=body, headers={"authorization": "Bearer " + TOKEN}).status_code == 401
    )
    claims["sub"] = str(uuid4())
    assert (
        client.post(
            "/internal/v2/units",
            content=body,
            headers={"authorization": "Bearer " + jwt.encode(claims, TOKEN, algorithm="HS256")},
        ).status_code
        == 401
    )


def test_cache_eviction_is_authenticated_strict_and_idempotent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Deleting source caches requires body-bound worker authority, never a supplied URL."""
    monkeypatch.setattr("document_processor.processing_api.tempfile.gettempdir", lambda: str(tmp_path))
    config = Settings(processor_service_token=SecretStr(TOKEN))
    client = TestClient(create_app(config, lambda: {"test": "up"}))
    digest = "a" * 64
    cached = tmp_path / "docintel-source-cache" / digest
    cached.write_bytes(b"private synthetic source")
    value = {"contractVersion": "2.0", "unitId": str(uuid4()), "attemptId": str(uuid4()), "sha256": digest}

    def send(payload: dict, authorized: bool = True):
        body = json.dumps(payload)
        claims = {
            "sub": payload["unitId"],
            "jti": payload["attemptId"],
            "iss": "docintel-worker",
            "aud": "docintel-processor-v2",
            "iat": int(time.time()),
            "exp": int(time.time()) + 60,
            "bodySha256": hashlib.sha256(body.encode()).hexdigest(),
        }
        headers = {"authorization": "Bearer " + jwt.encode(claims, TOKEN, algorithm="HS256")} if authorized else {}
        return client.post("/internal/v2/cache/evict", content=body, headers=headers)

    assert send(value, False).status_code == 401
    assert send({**value, "url": "http://169.254.169.254/"}).status_code == 422
    assert send({**value, "sha256": "../other"}).status_code == 422
    assert send(value).status_code == 200
    assert not cached.exists()
    assert send(value).status_code == 200
