"""Real format fixtures and IR invariants; actual OCR is covered through the Docker integration suite."""

import json
from pathlib import Path
from uuid import uuid4

import pytest
from jsonschema import validate

from document_processor.contracts import AdapterOptions, Limits, UnitOptions
from document_processor.parsers import process_unit
from document_processor.policy import ProcessingError
from document_processor.spreadsheet_adapter import normalized

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "tests/fixtures/adapters"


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


def unit(name: str, fmt: str, options: UnitOptions, limits: Limits) -> dict:
    identity = {"document_id": str(uuid4()), "unit_id": str(uuid4()), "source_name": name}
    result, _ = process_unit(FIXTURES / name, fmt, options, limits, identity)
    if options.kind != "probe":
        validate(
            result, json.loads((ROOT / "packages/contracts/ir/v1/intermediate.schema.json").read_text(encoding="utf-8"))
        )
        assert result["documentId"] == identity["document_id"]
        assert result["unitId"] == identity["unit_id"]
    return result


def test_digital_geometry_and_tables(limits: Limits) -> None:
    result = unit("digital.pdf", "pdf", UnitOptions(kind="pdf_page"), limits)
    assert "INV-DIG-1001" in result["text"]
    assert len(result["tables"]) == 1
    assert result["tables"][0]["rows"][1]["cells"][0]["raw"] == "Office supplies"
    assert all(
        block["source"]["page"] == 1 and all(0 <= value <= 1 for value in block["box"])
        for block in result["textBlocks"]
    )
    assert not any(engine["name"] == "tesseract" for engine in result["engines"])


@pytest.mark.parametrize(
    ("name", "fmt", "sheets", "pages"),
    [
        ("mixed-document.pdf", "pdf", 0, 4),
        ("frames.tiff", "tiff", 0, 2),
        ("provenance.xlsx", "xlsx", 2, 0),
        ("provenance.xls", "xls", 1, 0),
        ("utf16.csv", "csv", 1, 0),
        ("cp1252.csv", "csv", 1, 0),
    ],
)
def test_structure_and_encodings(name: str, fmt: str, sheets: int, pages: int, limits: Limits) -> None:
    settings = AdapterOptions(encoding="cp1252") if name == "cp1252.csv" else AdapterOptions()
    result = unit(name, fmt, UnitOptions(kind="probe", adapter=settings), limits)
    assert len(result["sheets"]) == sheets and result["pageCount"] == pages


@pytest.mark.parametrize(
    ("name", "fmt"),
    [
        ("damaged.pdf", "pdf"),
        ("password.pdf", "pdf"),
        ("damaged.jpg", "jpeg"),
        ("damaged.tiff", "tiff"),
        ("damaged.xlsx", "xlsx"),
        ("damaged.xls", "xls"),
        ("damaged.csv", "csv"),
        ("macro.xlsx", "xlsx"),
    ],
)
def test_explicit_failure_fixtures(name: str, fmt: str, limits: Limits) -> None:
    assert (FIXTURES / name).is_file()
    with pytest.raises(ProcessingError) as error:
        unit(name, fmt, UnitOptions(kind="probe"), limits)
    if name == "password.pdf":
        assert isinstance(error.value, ProcessingError) and error.value.code == "ENCRYPTED_DOCUMENT"
    if name == "macro.xlsx":
        assert isinstance(error.value, ProcessingError) and error.value.code == "UNSUPPORTED_CONTENT"


def test_xlsx_provenance_merges_headers_and_formula_cache(limits: Limits) -> None:
    data = unit(
        "provenance.xlsx",
        "xlsx",
        UnitOptions(kind="sheet_chunk", row_count=5, adapter=AdapterOptions(locale="de-DE")),
        limits,
    )
    rows = data["rows"]
    assert rows[0]["cells"][1]["mergedAnchor"] == "A1"
    assert rows[2]["cells"][2]["normalized"] == {"kind": "decimal", "value": "1234.56"}
    assert rows[2]["cells"][4]["formula"] == "=C3+D3"
    assert rows[2]["cells"][4]["cachedStatus"] == "absent"
    assert rows[3]["blank"] and rows[4]["repeatedHeader"]
    assert rows[2]["cells"][2]["source"]["address"] == "C3"
    cached = unit("cached-formula.xlsx", "xlsx", UnitOptions(kind="sheet_chunk", row_count=3), limits)
    assert cached["rows"][2]["cells"][4]["cachedValue"] == "1258.01"
    assert cached["rows"][2]["cells"][4]["cachedStatus"] == "potentially_stale"
    external = unit("external.xlsx", "xlsx", UnitOptions(kind="sheet_chunk", row_count=3), limits)
    assert any(warning.startswith("EXTERNAL_LINKS_IGNORED") for warning in external["warnings"])


def test_xls_formula_tokens_and_dates(limits: Limits) -> None:
    result = unit("provenance.xls", "xls", UnitOptions(kind="sheet_chunk", row_count=6), limits)
    formula = result["rows"][2]["cells"][4]
    assert formula["formula"] == "=SUM(C3:D3)" and formula["formulaTokens"]
    assert formula["cachedStatus"] == "absent"
    assert result["rows"][3]["cells"][0]["normalized"]["value"].startswith("2026-12-31")
    assert result["rows"][4]["blank"] and result["rows"][5]["repeatedHeader"]


def test_dates_locale_and_chunks_remain_raw(limits: Limits) -> None:
    western = unit(
        "cp1252.csv",
        "csv",
        UnitOptions(kind="csv_chunk", row_count=2, adapter=AdapterOptions(encoding="cp1252", locale="de-DE")),
        limits,
    )
    assert western["rows"][1]["cells"][0]["raw"] == "Müller"
    assert western["rows"][1]["cells"][1]["normalized"]["value"] == "123.45"
    result = unit(
        "utf16.csv",
        "csv",
        UnitOptions(
            kind="csv_chunk", start_row=2, row_count=3, adapter=AdapterOptions(locale="de-DE", date_order="dmy")
        ),
        limits,
    )
    assert result["metadata"]["delimiter"] == ";" and result["metadata"]["encoding"] == "utf-16"
    assert result["rows"][0]["cells"][1]["raw"] == "1.234,56"
    assert result["rows"][0]["cells"][2]["normalized"]["value"] == "2026-12-31"
    assert result["rows"][1]["blank"] and result["rows"][2]["repeatedHeader"]
    assert normalized("01/02/2026", AdapterOptions())[0] is None
    assert normalized("1,234", AdapterOptions())[0] is None
    assert normalized("000123", AdapterOptions())[0] is None
    dates = unit("provenance.xlsx", "xlsx", UnitOptions(kind="sheet_chunk", ordinal=2, row_count=2), limits)
    assert dates["rows"][1]["cells"][0]["numberFormat"] == "dd/mm/yyyy"


def test_blank_frame_is_explicit(limits: Limits) -> None:
    result = unit("frames.tiff", "tiff", UnitOptions(kind="image_frame", ordinal=2), limits)
    assert result["quality"]["blank"] and not result["textBlocks"]


def test_array_formulas_and_incorrect_dimensions(limits: Limits) -> None:
    array = unit("array-formula.xlsx", "xlsx", UnitOptions(kind="sheet_chunk", row_count=2), limits)
    formula = array["rows"][0]["cells"][1]
    assert formula["formula"] == "=SUM(A1:A2)" and formula["formulaTokens"]
    assert "object at" not in formula["raw"]
    structure = unit("incorrect-dimensions.xlsx", "xlsx", UnitOptions(kind="probe"), limits)
    assert structure["sheets"][0]["rows"] == 5 and structure["sheets"][0]["columns"] == 5
    chunk = unit("incorrect-dimensions.xlsx", "xlsx", UnitOptions(kind="sheet_chunk", row_count=5), limits)
    assert chunk["rows"][4]["repeatedHeader"]


def test_rotation_geometry_maps_to_original_canvas() -> None:
    from document_processor.ocr import mapped_box, rotation_inverse

    matrix = rotation_inverse(1200, 800, 800, 1200, 90)
    box, polygon = mapped_box((0, 0, 800, 1200), matrix, (1200, 800))
    assert box == pytest.approx((0, 0, 1, 1))
    assert polygon[0] == pytest.approx((1, 0))
