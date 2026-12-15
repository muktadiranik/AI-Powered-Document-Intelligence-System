"""Raw workbook ingestion with cell provenance and conservative syntactic normalization."""

import base64
import codecs
import contextlib
import csv
import hashlib
import io
import json
import re
import struct
import zipfile
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any
from xml.etree.ElementTree import tostring

from defusedxml.ElementTree import iterparse

from document_processor.contracts import AdapterOptions, Limits, UnitOptions
from document_processor.intermediate import (
    Cell,
    Intermediate,
    NormalizedValue,
    Row,
    SourceRef,
    Table,
    engine,
    export_ir,
)
from document_processor.policy import ProcessingError, require


def normalized(value: Any, settings: AdapterOptions) -> tuple[NormalizedValue | None, list[str]]:
    """Require explicit locale/date order for ambiguous strings; never assign financial meaning."""
    if isinstance(value, bool):
        return NormalizedValue(kind="boolean", value=str(value).lower()), []
    if isinstance(value, datetime):
        return NormalizedValue(kind="datetime", value=value.isoformat()), []
    if isinstance(value, date):
        return NormalizedValue(kind="date", value=value.isoformat()), []
    if value is None or value == "":
        return None, []
    text = str(value).strip()
    if not isinstance(value, str):
        try:
            number = Decimal(text)
            return (
                (NormalizedValue(kind="decimal", value=format(number, "f")), [])
                if number.is_finite()
                else (None, ["NON_FINITE_NUMBER"])
            )
        except InvalidOperation:
            return None, []
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            return NormalizedValue(kind="date", value=date.fromisoformat(text).isoformat()), []
        if re.fullmatch(r"\d{1,2}[/.]\d{1,2}[/.]\d{4}", text):
            if settings.date_order == "iso":
                return None, ["AMBIGUOUS_DATE: explicit date order required"]
            pattern = ("%d/%m/%Y" if settings.date_order == "dmy" else "%m/%d/%Y").replace(
                "/", "." if "." in text else "/"
            )
            return NormalizedValue(kind="date", value=datetime.strptime(text, pattern).date().isoformat()), []
    except ValueError:
        return None, ["INVALID_DATE"]
    # Preserve numeric-looking identifiers with leading zeroes.
    if re.match(r"^[+-]?0\d", text):
        return None, []
    decimal_separator, group_separator = {
        "neutral": (".", None),
        "en-US": (".", ","),
        "de-DE": (",", "."),
        "fr-FR": (",", " "),
    }[settings.locale]
    candidate = text.replace("\u00a0", " ").replace("\u202f", " ")
    if group_separator:
        escaped = re.escape(group_separator)
        pattern = rf"[+-]?(?:\d{{1,3}}(?:{escaped}\d{{3}})+|\d+)(?:{re.escape(decimal_separator)}\d+)?"
    else:
        pattern = r"[+-]?\d+(?:\.\d+)?"
    if not re.fullmatch(pattern, candidate):
        return None, (["AMBIGUOUS_NUMBER: locale required"] if re.fullmatch(r"[+-]?[\d., ]+", candidate) else [])
    if settings.locale == "neutral" and re.fullmatch(r"[+-]?\d{1,3}\.\d{3}", candidate):
        return None, ["AMBIGUOUS_NUMBER: locale required"]
    if group_separator:
        candidate = candidate.replace(group_separator, "")
    candidate = candidate.replace(decimal_separator, ".")
    return NormalizedValue(kind="decimal", value=format(Decimal(candidate), "f")), []


def csv_configuration(path: Path, settings: AdapterOptions) -> tuple[str, str]:
    """Detect BOM encodings and a restricted delimiter; unknown encodings need explicit configuration."""
    with path.open("rb") as stream:
        sample = stream.read(8192)
    encoding: str = settings.encoding
    if encoding == "auto":
        encoding = "utf-16" if sample[:2] in {b"\xff\xfe", b"\xfe\xff"} else "utf-8-sig"
    try:
        text = codecs.getincrementaldecoder(encoding)(errors="strict").decode(sample, final=False)
    except UnicodeError as error:
        raise ProcessingError("UNSUPPORTED_ENCODING", "Use explicit encoding for non-UTF CSV content") from error
    if settings.delimiter != "auto":
        return encoding, settings.delimiter
    try:
        return encoding, csv.Sniffer().sniff(text, delimiters=",;\t|").delimiter
    except csv.Error:
        return encoding, ","


def csv_rows(path: Path, limits: Limits, settings: AdapterOptions | None = None) -> Any:
    """Stream logical CSV records without guessing types or dropping blank rows."""
    encoding, delimiter = csv_configuration(path, settings or AdapterOptions())
    csv.field_size_limit(limits.max_cell_chars)
    try:
        with path.open(encoding=encoding, newline="") as stream:
            for index, values in enumerate(csv.reader(stream, delimiter=delimiter, strict=True), 1):
                require(index <= limits.max_rows, "CSV row limit exceeded")
                require(len(values) <= limits.max_columns, "CSV column limit exceeded")
                require(sum(len(value) for value in values) <= 1048576, "CSV record limit exceeded")
                if any("\0" in value for value in values):
                    raise ProcessingError("CORRUPT_INPUT", "CSV contains NUL characters")
                yield index, values
    except UnicodeError as error:
        raise ProcessingError("UNSUPPORTED_ENCODING", "CSV encoding does not match the configured decoder") from error
    except csv.Error as error:
        raise ProcessingError("CORRUPT_INPUT", "CSV records are malformed or exceed field limits") from error


def raw_text(value: Any) -> str:
    """Preserve empty/raw observed values; native dates remain ISO strings with source format metadata."""
    return "" if value is None else value.isoformat() if isinstance(value, date | datetime) else str(value)


def make_cell(
    value: Any,
    row: int,
    column: int,
    sheet: int,
    sheet_name: str,
    settings: AdapterOptions,
    limits: Limits,
    **extra: Any,
) -> Cell:
    """Construct one evidence-bearing cell without interpreting it as an invoice field."""
    from openpyxl.utils import get_column_letter

    raw = raw_text(value)
    require(len(raw) <= limits.max_cell_chars, "Cell character limit exceeded")
    result, warnings_out = normalized(value, settings)
    address = f"{get_column_letter(column)}{row}"
    return Cell(
        raw=raw,
        type="empty" if value is None or value == "" else type(value).__name__,
        column=column,
        address=address,
        source=SourceRef(sheet=sheet, sheet_name=sheet_name, row=row, column=column, address=address),
        normalized=result,
        warnings=warnings_out,
        **extra,
    )


def xlsx_xml(
    path: Path, sheet_path: str, start: int, end: int, limits: Limits
) -> tuple[dict[str, dict[str, Any]], list[str], int, int]:
    """Preserve selected cells' storage lexemes/formulas and bounded merged-range metadata."""
    cells: dict[str, dict[str, Any]] = {}
    max_row = max_column = cell_count = 0
    from openpyxl.utils.cell import coordinate_to_tuple

    merges: list[str] = []
    namespace = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    with zipfile.ZipFile(path) as archive, archive.open(sheet_path) as stream:
        iterator = iterparse(stream, events=("start", "end"))
        root = None
        sheet_data = None
        for event, element in iterator:
            if root is None:
                root = element
            if event == "start" and element.tag.rsplit("}", 1)[-1] == "sheetData":
                sheet_data = element
            if event != "end":
                continue
            tag = element.tag.rsplit("}", 1)[-1]
            if tag == "c":
                address = element.attrib.get("r", "")
                match = re.fullmatch(r"[A-Z]+(\d+)", address)
                if match:
                    row_index, column_index = coordinate_to_tuple(address)
                    max_row = max(max_row, row_index)
                    max_column = max(max_column, column_index)
                    cell_count += 1
                    require(
                        max_row <= limits.max_rows and max_column <= limits.max_columns,
                        "Sheet dimensions exceed limits",
                    )
                    require(cell_count <= limits.max_cells, "Sheet cell budget exceeded")
                if match and start <= int(match.group(1)) <= end:
                    v = element.find(namespace + "v")
                    f = element.find(namespace + "f")
                    cells[address] = {
                        "storageRaw": v.text if v is not None else None,
                        "hasFormula": f is not None,
                        "formula": f.text if f is not None else None,
                        "formulaTokens": base64.b64encode(tostring(f)).decode("ascii") if f is not None else None,
                        "type": element.attrib.get("t"),
                    }
                element.clear()
            elif tag == "mergeCell":
                merges.append(element.attrib["ref"])
                require(len(merges) <= 10000, "Merged range limit exceeded")
                element.clear()
            elif tag == "row":
                max_row = max(max_row, int(element.attrib.get("r", "0")))
                require(max_row <= limits.max_rows, "Sheet row limit exceeded")
                element.clear()
                if sheet_data is not None:
                    sheet_data.clear()
            elif tag == "sheetData":
                element.clear()
    return cells, merges, max_row, max_column


def merged_anchor(address: str, ranges: list[str]) -> str | None:
    from openpyxl.utils.cell import coordinate_to_tuple, get_column_letter, range_boundaries

    row, col = coordinate_to_tuple(address)
    for value in ranges:
        left, top, right, bottom = range_boundaries(value)
        if left <= col <= right and top <= row <= bottom:
            return f"{get_column_letter(left)}{top}"
    return None


def xls_formulas(
    book: Any, ordinal: int, start: int, end: int, limits: Limits
) -> dict[tuple[int, int], dict[str, Any]]:
    """Preserve BIFF8 formula RPN and decompile supported tokens; never evaluate them."""
    from xlrd.formula import FMLA_TYPE_CELL, decompile_formula

    found = {}
    memory = book.mem
    if book.biff_version != 80:
        raise ProcessingError("UNSUPPORTED_CONTENT", "Legacy pre-BIFF8 XLS formula provenance is unsupported")
    position = book._sh_abs_posn[ordinal - 1]
    while position + 4 <= len(memory):
        record, length = struct.unpack_from("<HH", memory, position)
        position += 4
        require(position + length <= len(memory), "Truncated BIFF record")
        data = memory[position : position + length]
        position += length
        if record == 0x000A:
            break
        if record != 0x0006 or length < 22:
            continue
        row, col = struct.unpack_from("<HH", data)
        if not start <= row + 1 <= end:
            continue
        token_length = struct.unpack_from("<H", data, 20)[0]
        tokens = data[22 : 22 + token_length]
        require(len(tokens) == token_length, "Truncated XLS formula tokens")
        formula = None
        with contextlib.suppress(Exception):
            formula = decompile_formula(book, tokens, len(tokens), FMLA_TYPE_CELL, browx=row, bcolx=col)
        found[(row + 1, col + 1)] = {
            "formula": "=" + formula if formula else None,
            "formulaTokens": base64.b64encode(tokens).decode("ascii"),
        }
        require(len(found) <= limits.max_cells, "Formula count exceeded")
    return found


def spreadsheet_unit(
    path: Path, fmt: str, options: UnitOptions, limits: Limits, identity: dict[str, Any]
) -> dict[str, Any]:
    """One raw sheet/chunk with empty rows, header markers, merges and formula/cache separation."""
    from openpyxl import load_workbook

    from document_processor.parsers import check_zip

    require(options.row_count <= limits.rows_per_unit, "Row unit exceeds configured size")
    end = options.start_row + options.row_count - 1
    require(end <= limits.max_rows, "Row range exceeds configured limit")
    rows: list[Row] = []
    merges: list[str] = []
    warnings_out: list[str] = []
    metadata: dict[str, Any] = {
        "interpretation": "raw_ingestion",
        "locale": options.adapter.locale,
        "dateOrder": options.adapter.date_order,
    }
    sheet_name = "CSV"
    engines = [engine("openpyxl")] if fmt == "xlsx" else [engine("xlrd")] if fmt == "xls" else []
    headers: set[str] = set()

    def header_repeated(values: tuple[str, ...]) -> bool:
        nonempty = [value for value in values if value.strip()]
        candidate = len(nonempty) >= 2 and all(any(character.isalpha() for character in value) for value in nonempty)
        digest = hashlib.sha256(json.dumps(values).encode()).hexdigest()
        repeated = candidate and digest in headers
        if candidate and len(headers) < 20:
            headers.add(digest)
        return repeated

    def append(index: int, cells: list[Cell]) -> None:
        signature = tuple(cell.raw for cell in cells)
        blank = not any(value.strip() for value in signature)
        repeated = header_repeated(signature)
        if index >= options.start_row:
            rows.append(Row(row=index, cells=cells, blank=blank, repeated_header=repeated))

    if fmt == "csv":
        encoding, delimiter = csv_configuration(path, options.adapter)
        metadata.update(encoding=encoding, delimiter=delimiter)
        for index, values in csv_rows(path, limits, options.adapter):
            if index > end:
                break
            append(
                index,
                [
                    make_cell(value, index, col, 1, sheet_name, options.adapter, limits)
                    for col, value in enumerate(values, 1)
                ],
            )
        import platform

        from document_processor.intermediate import Engine

        engines = [
            Engine(
                name="python.csv",
                version=platform.python_version(),
                configuration={"encoding": encoding, "delimiter": delimiter},
            )
        ]
    elif fmt == "xlsx":
        check_zip(path, limits)
        with path.open("rb") as first, path.open("rb") as second:
            workbook = load_workbook(first, read_only=True, data_only=False, keep_links=False)
            cached = load_workbook(second, read_only=True, data_only=True, keep_links=False)
            try:
                sheet = workbook.worksheets[options.ordinal - 1]
                values = cached.worksheets[options.ordinal - 1]
                sheet_name = sheet.title
                columns = sheet.max_column or 0
                require(columns <= limits.max_columns, "Sheet column limit exceeded")
                storage, merges, actual_rows, actual_columns = xlsx_xml(
                    path, sheet._worksheet_path, options.start_row, end, limits
                )
                columns = actual_columns
                end = min(end, actual_rows)
                sheet.reset_dimensions()
                values.reset_dimensions()
                metadata.update(
                    workbookEpoch=workbook.epoch.isoformat(),
                    hidden=sheet.sheet_state != "visible",
                    calculationMode=getattr(workbook.calculation, "calcMode", None),
                    formulaEncoding="OOXML_f_element_base64",
                )
                with zipfile.ZipFile(path) as archive:
                    if any(name.startswith("xl/externalLinks/") for name in archive.namelist()):
                        warnings_out.append("EXTERNAL_LINKS_IGNORED: no external workbook fetched")
                for index, (source_row, cached_row) in enumerate(
                    zip(
                        sheet.iter_rows(max_row=end, max_col=columns),
                        values.iter_rows(max_row=end, max_col=columns),
                        strict=True,
                    ),
                    1,
                ):
                    if index < options.start_row:
                        header_repeated(tuple(raw_text(cell.value) for cell in source_row))
                        continue
                    cells = []
                    for col, (source_cell, cached_cell) in enumerate(zip(source_row, cached_row, strict=True), 1):
                        cell = make_cell(
                            source_cell.value,
                            index,
                            col,
                            options.ordinal,
                            sheet_name,
                            options.adapter,
                            limits,
                            number_format=source_cell.number_format,
                        )
                        entry = storage.get(cell.address or "", {})
                        cell.storage_raw = entry.get("storageRaw")
                        cell.merged_anchor = merged_anchor(cell.address or "", merges)
                        if source_cell.data_type == "f" or entry.get("hasFormula"):
                            cell.type = "formula"
                            formula_text = (
                                source_cell.value
                                if isinstance(source_cell.value, str)
                                else getattr(source_cell.value, "text", None) or entry.get("formula")
                            )
                            cell.formula = ("=" + formula_text.lstrip("=")) if formula_text else None
                            cell.formula_tokens = entry.get("formulaTokens")
                            cell.raw = cell.formula or ""
                            require(len(cell.raw) <= limits.max_cell_chars, "Formula character limit exceeded")
                            cell.normalized = None
                            cell.cached_value = raw_text(cached_cell.value) if cached_cell.value is not None else None
                            cell.cached_status = "absent" if cell.cached_value is None else "potentially_stale"
                            cell.warnings = [
                                "FORMULA_NOT_EVALUATED",
                                "FORMULA_CACHE_MISSING"
                                if cell.cached_value is None
                                else "FORMULA_CACHE_POTENTIALLY_STALE",
                            ]
                            if not cell.formula:
                                cell.warnings.append("FORMULA_TEXT_UNAVAILABLE: original OOXML formula preserved")
                            if "[" in (cell.formula or ""):
                                cell.warnings.append("EXTERNAL_OR_STRUCTURED_REFERENCE_NOT_EVALUATED")
                        elif source_cell.data_type == "n" and cell.storage_raw:
                            number = Decimal(cell.storage_raw)
                            if (
                                number.is_finite()
                                and abs(number.adjusted()) <= limits.max_cell_chars
                                and len(number.as_tuple().digits) <= limits.max_cell_chars
                            ):
                                cell.normalized = NormalizedValue(kind="decimal", value=format(number, "f"))
                            else:
                                cell.normalized = None
                                cell.warnings.append("NUMBER_NORMALIZATION_RANGE_EXCEEDED")
                        elif source_cell.data_type == "e":
                            cell.type = "error"
                            cell.normalized = None
                            cell.warnings.append("SOURCE_CELL_ERROR")
                        if cached_cell.data_type == "e":
                            cell.warnings.append("FORMULA_CACHE_ERROR")
                        if (
                            cell.storage_raw == "60"
                            and isinstance(source_cell.value, date)
                            and workbook.epoch.year == 1899
                        ):
                            cell.normalized = None
                            cell.warnings.append("INVALID_EXCEL_1900_LEAP_DAY")
                        cells.append(cell)
                    append(index, cells)
                warnings_out.append("FORMULAS_NOT_RECALCULATED: formula text and source caches are separate")
            finally:
                workbook.close()
                cached.close()
    elif fmt == "xls":
        import xlrd

        # keep mmap alive until selected cells/formula records have been copied.
        book = xlrd.open_workbook(str(path), on_demand=True, formatting_info=True, logfile=io.StringIO())
        try:
            sheet = book.sheet_by_index(options.ordinal - 1)
            sheet_name = sheet.name
            require(sheet.ncols <= limits.max_columns, "Sheet column limit exceeded")
            formulas = xls_formulas(book, options.ordinal, options.start_row, end, limits)
            from openpyxl.utils import get_column_letter

            merges = [
                f"{get_column_letter(left + 1)}{top + 1}:{get_column_letter(right)}{bottom}"
                for top, bottom, left, right in sheet.merged_cells
            ]
            require(len(merges) <= 10000, "Merged range limit exceeded")
            metadata.update(
                dateSystem="1904" if book.datemode else "1900",
                hidden=bool(sheet.visibility),
                formulaEncoding="BIFF8_RPN_base64",
            )
            for index in range(min(end, sheet.nrows)):
                cells = []
                for col in range(sheet.ncols):
                    original = sheet.cell(index, col)
                    value = original.value
                    if original.ctype == xlrd.XL_CELL_BOOLEAN:
                        value = bool(value)
                    if original.ctype == xlrd.XL_CELL_ERROR:
                        value = xlrd.error_text_from_code.get(value, "UNKNOWN_EXCEL_ERROR")
                    if original.ctype == xlrd.XL_CELL_DATE:
                        with contextlib.suppress(ValueError):
                            value = xlrd.xldate.xldate_as_datetime(value, book.datemode)
                    cell = make_cell(value, index + 1, col + 1, options.ordinal, sheet_name, options.adapter, limits)
                    cell.storage_raw = raw_text(original.value)
                    if original.ctype == xlrd.XL_CELL_ERROR:
                        cell.type = "error"
                        cell.normalized = None
                        cell.warnings.append("SOURCE_CELL_ERROR")
                    cell.number_format = book.format_map[book.xf_list[original.xf_index].format_key].format_str
                    cell.merged_anchor = merged_anchor(cell.address or "", merges)
                    formula = formulas.get((index + 1, col + 1))
                    if formula:
                        cell.type = "formula"
                        cell.formula = formula["formula"]
                        cell.formula_tokens = formula["formulaTokens"]
                        cell.normalized = None
                        cell.cached_value = raw_text(value) if value != "" else None
                        cell.raw = cell.formula or ""
                        cell.cached_status = "absent" if cell.cached_value is None else "potentially_stale"
                        cell.warnings = [
                            "FORMULA_NOT_EVALUATED",
                            "FORMULA_CACHE_MISSING" if cell.cached_value is None else "FORMULA_CACHE_POTENTIALLY_STALE",
                        ]
                        if not cell.formula:
                            cell.warnings.append("FORMULA_TEXT_UNAVAILABLE: original BIFF tokens preserved")
                    if original.ctype == xlrd.XL_CELL_DATE and book.datemode == 0 and int(original.value) == 60:
                        cell.normalized = None
                        cell.warnings.append("INVALID_EXCEL_1900_LEAP_DAY")
                    cells.append(cell)
                append(index + 1, cells)
            warnings_out.append("XLS_FORMULA_CACHES_UNVERIFIED: no formulas, macros or external links executed")
        finally:
            book.release_resources()
    else:
        raise ProcessingError("CONTRACT_MISMATCH", "Unsupported spreadsheet unit")
    warnings_out.extend(
        sorted(
            {
                warning
                for row in rows
                for cell in row.cells
                for warning in cell.warnings
                if warning in {"FORMULA_CACHE_MISSING", "FORMULA_CACHE_POTENTIALLY_STALE"}
            }
        )
    )
    result = Intermediate(
        **identity,
        kind=options.kind,
        tables=[Table(source=SourceRef(sheet=options.ordinal, sheet_name=sheet_name), rows=rows, merged_ranges=merges)],
        engines=engines,
        warnings=warnings_out,
        metadata=metadata,
    )
    payload = export_ir(result)
    payload.update(sheet=options.ordinal, startRow=options.start_row)
    return payload
