"""Actual native/parser compatibility checks with synthetic files."""

import csv
from pathlib import Path

import pdfplumber
import pypdfium2
from openpyxl import load_workbook
from PIL import Image

from document_processor.main import runtime_checks

FIXTURES = Path(__file__).resolve().parents[3] / "tests/fixtures"


def test_required_parsers_import() -> None:
    checks = runtime_checks()
    assert all(value == "up" for name, value in checks.items() if name not in {"tesseract", "sandbox"})


def test_digital_pdf_native_extraction_and_rendering() -> None:
    with pdfplumber.open(FIXTURES / "digital-invoice.pdf") as pdf:
        assert "INV-0001" in (pdf.pages[0].extract_text() or "")
    with pypdfium2.PdfDocument(FIXTURES / "digital-invoice.pdf") as pdf:
        page = pdf[0]
        bitmap = page.render(scale=0.5)
        assert bitmap.width > 0
        bitmap.close()
        page.close()


def test_frames_sheets_and_csv_are_readable() -> None:
    with Image.open(FIXTURES / "two-frames.tiff") as image:
        assert image.n_frames == 2
    workbook = load_workbook(FIXTURES / "two-sheets.xlsx", read_only=True, data_only=False)
    try:
        assert len(workbook.sheetnames) == 2
        assert workbook["Invoices"]["A2"].value == "INV-0001"
        assert workbook["Formula notes"]["B1"].value == "=1+1"
    finally:
        workbook.close()
    with (FIXTURES / "transactions.csv").open(newline="", encoding="utf-8") as source:
        rows = list(csv.DictReader(source))
    assert rows[0]["description"] == "Office supplies, December"
