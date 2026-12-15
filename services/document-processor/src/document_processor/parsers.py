"""Bounded structure discovery and ingestion artifacts; no financial inference."""

import json
import math
import warnings
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any

from document_processor.contracts import Limits, UnitOptions
from document_processor.policy import ProcessingError, require
from document_processor.spreadsheet_adapter import csv_rows, xlsx_xml


def check_zip(path: Path, limits: Limits) -> None:
    """Validate OOXML members before the reader expands XML/shared-string tables."""
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        require(len(entries) <= limits.max_zip_entries, "Workbook ZIP entry limit exceeded")
        require(
            sum(item.file_size for item in entries) <= limits.max_decompressed_bytes,
            "Workbook decompression budget exceeded",
        )
        for item in entries:
            member = PurePosixPath(item.filename)
            if member.is_absolute() or ".." in member.parts or "\\" in item.filename or item.flag_bits & 1:
                raise ProcessingError("UNSUPPORTED_CONTENT", "Unsafe or encrypted workbook member")
            require(
                item.file_size / max(1, item.compress_size) <= limits.max_compression_ratio,
                "Workbook compression ratio exceeded",
            )
            if "vbaproject" in item.filename.lower():
                raise ProcessingError("UNSUPPORTED_CONTENT", "Macro-enabled workbooks are unsupported")
        if "xl/workbook.xml" not in archive.namelist() or "[Content_Types].xml" not in archive.namelist():
            raise ProcessingError("CORRUPT_INPUT", "ZIP is not an XLSX workbook")


def image_info(path: Path, ordinal: int, limits: Limits, decode: bool) -> dict[str, Any]:
    """Inspect/decode one frame only, with pixel checks before allocation."""
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = limits.max_pixels
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        with Image.open(path) as image:
            image.seek(ordinal - 1)
            require(image.width * image.height <= limits.max_pixels, "Image pixel limit exceeded")
            require(
                image.width * image.height * max(4, len(image.getbands())) <= limits.max_decompressed_bytes,
                "Image decoded-byte budget exceeded",
            )
            if decode:
                image.load()
            return {
                "width": image.width,
                "height": image.height,
                "mode": image.mode,
                "frames": getattr(image, "n_frames", 1),
            }


def probe(path: Path, fmt: str, limits: Limits, options: UnitOptions | None = None) -> dict[str, Any]:
    """Discover at most 1,000 pages/frames or bounded sheet dimensions."""
    structure: dict[str, Any] = {"format": fmt, "pageCount": 0, "sheets": []}
    if fmt == "pdf":
        import pypdfium2

        try:
            with pypdfium2.PdfDocument(path) as document:
                structure["pageCount"] = len(document)
        except pypdfium2.PdfiumError as error:
            if "password" in str(error).lower():
                raise ProcessingError("ENCRYPTED_DOCUMENT", "Encrypted PDF is unsupported") from error
            raise ProcessingError("CORRUPT_INPUT", "PDF structure cannot be read") from error
        require(structure["pageCount"] <= limits.max_pages, "PDF page limit exceeded")
    elif fmt in {"jpeg", "png", "tiff"}:
        structure["pageCount"] = image_info(path, 1, limits, False)["frames"]
        require(structure["pageCount"] <= limits.max_pages, "Image frame limit exceeded")
    elif fmt == "csv":
        count, columns = 0, 0
        for index, row in csv_rows(path, limits, options.adapter if options else None):
            count = index
            columns = max(columns, len(row))
        require(count * columns <= limits.max_cells, "CSV cell budget exceeded")
        structure["sheets"] = [{"ordinal": 1, "name": "CSV", "rows": count, "columns": columns, "hidden": False}]
    elif fmt == "xlsx":
        from openpyxl import load_workbook

        check_zip(path, limits)
        with path.open("rb") as source:
            workbook = load_workbook(source, read_only=True, data_only=False, keep_links=False)
            try:
                require(len(workbook.worksheets) <= limits.max_sheets, "Workbook sheet limit exceeded")
                for ordinal, sheet in enumerate(workbook.worksheets, 1):
                    _, _, actual_rows, actual_columns = xlsx_xml(path, sheet._worksheet_path, 0, 0, limits)
                    structure["sheets"].append(
                        {
                            "ordinal": ordinal,
                            "name": sheet.title,
                            "rows": actual_rows,
                            "columns": actual_columns,
                            "hidden": sheet.sheet_state != "visible",
                        }
                    )
            finally:
                workbook.close()
    elif fmt == "xls":
        import xlrd

        workbook = xlrd.open_workbook(str(path), on_demand=True)
        try:
            require(workbook.nsheets <= limits.max_sheets, "Workbook sheet limit exceeded")
            for ordinal in range(workbook.nsheets):
                sheet = workbook.sheet_by_index(ordinal)
                structure["sheets"].append(
                    {
                        "ordinal": ordinal + 1,
                        "name": sheet.name,
                        "rows": sheet.nrows,
                        "columns": sheet.ncols,
                        "hidden": bool(sheet.visibility),
                    }
                )
                workbook.unload_sheet(ordinal)
        finally:
            workbook.release_resources()
    for sheet in structure["sheets"]:
        require(
            sheet["rows"] <= limits.max_rows and sheet["columns"] <= limits.max_columns,
            "Sheet dimensions exceed limits",
        )
    require(sum(sheet["rows"] for sheet in structure["sheets"]) <= limits.max_rows, "Workbook total row limit exceeded")
    require(
        sum(sheet["rows"] * sheet["columns"] for sheet in structure["sheets"]) <= limits.max_cells,
        "Workbook cell budget exceeded",
    )
    require(
        sum(math.ceil(sheet["rows"] / limits.rows_per_unit) for sheet in structure["sheets"]) <= 2000,
        "Processing unit count exceeded",
    )
    return structure


def _process_unit(
    path: Path, fmt: str, options: UnitOptions, limits: Limits, identity: dict[str, Any] | None = None
) -> tuple[dict[str, Any], list[str]]:
    """Dispatch one bounded unit to a focused adapter and validate its shared IR."""
    from document_processor.pdf_adapter import image_unit, pdf_unit
    from document_processor.spreadsheet_adapter import spreadsheet_unit

    if options.kind == "probe":
        return probe(path, fmt, limits, options), []
    source_identity = identity or {"source_name": path.name}
    if options.kind == "pdf_page" and fmt == "pdf":
        result = pdf_unit(path, options, limits, source_identity)
    elif options.kind == "image_frame" and fmt in {"jpeg", "png", "tiff"}:
        result = image_unit(path, options, limits, source_identity)
    elif (fmt == "csv" and options.kind == "csv_chunk") or (fmt in {"xlsx", "xls"} and options.kind == "sheet_chunk"):
        result = spreadsheet_unit(path, fmt, options, limits, source_identity)
    else:
        raise ProcessingError("CONTRACT_MISMATCH", "Unit kind does not match document format")
    return result, result["warnings"][:20]


def process_unit(
    path: Path, fmt: str, options: UnitOptions, limits: Limits, identity: dict[str, Any] | None = None
) -> tuple[dict[str, Any], list[str]]:
    """Expose stable failure categories at the adapter boundary, including probe failures."""
    try:
        return _process_unit(path, fmt, options, limits, identity)
    except ProcessingError:
        raise
    except MemoryError as error:
        raise ProcessingError("LIMIT_EXCEEDED", "Adapter memory budget exceeded") from error
    except FileNotFoundError as error:
        raise ProcessingError("SOURCE_UNAVAILABLE", "Authorized local source is unavailable", True) from error
    except Exception as error:
        if "DecompressionBomb" in type(error).__name__:
            raise ProcessingError("LIMIT_EXCEEDED", "Image dimensions exceed pixel budget") from error
        code = (
            "ENCRYPTED_DOCUMENT"
            if "encrypted" in str(error).lower() or "password" in str(error).lower()
            else "CORRUPT_INPUT"
        )
        raise ProcessingError(code, "Source structure could not be decoded") from error


def write_result(path: Path, data: dict[str, Any], limits: Limits) -> None:
    """Reject an oversized artifact explicitly instead of dropping rows or text."""
    encoded = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    require(len(encoded) <= limits.max_artifact_bytes, "Unit artifact exceeds output budget; lower rows per unit")
    path.write_bytes(encoded)
