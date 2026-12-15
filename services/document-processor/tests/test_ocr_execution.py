"""Execute real OCR when installed; classify dependency and engine failures explicitly."""

import shutil
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest

from document_processor.ocr import run_tesseract
from document_processor.policy import ProcessingError

SOURCE = Path(__file__).resolve().parents[3] / "tests/fixtures/adapters/scan.png"


@pytest.mark.ocr
def test_real_tesseract_execution(tmp_path: Path) -> None:
    """A missing binary is an explicit skip, never a successful fake OCR run."""
    if not shutil.which("tesseract"):
        pytest.skip("not run: Tesseract is not installed on this host; Docker adapter suite executes real OCR")
    output = tmp_path / "recognized"
    run_tesseract(SOURCE, output, ["-l", "eng", "--psm", "6"], 20)
    assert "INV-OCR-2047" in output.with_suffix(".txt").read_text(encoding="utf-8")


def test_missing_ocr_dependency(tmp_path: Path) -> None:
    """Dependency absence stays distinct from corrupt input."""
    with patch("document_processor.ocr.shutil.which", return_value=None), pytest.raises(ProcessingError) as error:
        run_tesseract(SOURCE, tmp_path / "out", [], 1)
    assert error.value.code == "OCR_UNAVAILABLE"


@pytest.mark.parametrize("timeout", [False, True])
def test_ocr_crash_and_timeout(tmp_path: Path, timeout: bool) -> None:
    """Injected engine crashes and timeouts must not fabricate OCR observations."""
    result = subprocess.CompletedProcess(["tesseract"], 1)
    with (
        patch("document_processor.ocr.shutil.which", return_value="tesseract"),
        patch(
            "document_processor.ocr.subprocess.run",
            side_effect=subprocess.TimeoutExpired("tesseract", 1) if timeout else None,
            return_value=result,
        ),
        pytest.raises(ProcessingError) as error,
    ):
        run_tesseract(SOURCE, tmp_path / "out", [], 1)
    assert error.value.code == ("OCR_TIMEOUT" if timeout else "OCR_FAILED")
