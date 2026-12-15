"""Versioned document IR. Values remain source observations, never invoice interpretations."""

from importlib.metadata import version
from typing import Any, Literal
from uuid import UUID

from pydantic import Field

from document_processor.contracts import Contract


class SourceRef(Contract):
    """One-based source locations; document/workbook identity is inherited from the root."""

    page: int | None = None
    frame: int | None = None
    sheet: int | None = None
    sheet_name: str | None = None
    row: int | None = None
    column: int | None = None
    address: str | None = None


class TextBlock(Contract):
    """Normalized top-left source-canvas coordinates, with the transformed polygon retained."""

    text: str
    box: tuple[float, float, float, float]
    polygon: list[tuple[float, float]] = Field(default_factory=list)
    method: Literal["digital", "ocr"]
    confidence: float | None = None
    source: SourceRef


class NormalizedValue(Contract):
    """Safe syntactic conversion; all numeric values use decimal strings."""

    kind: Literal["decimal", "date", "datetime", "boolean"]
    value: str


class Cell(Contract):
    """Observed cell value, formula and cache are separate, including empty placeholders."""

    raw: str
    type: str
    column: int
    address: str | None = None
    source: SourceRef
    storage_raw: str | None = None
    number_format: str | None = None
    normalized: NormalizedValue | None = None
    formula: str | None = None
    formula_tokens: str | None = None
    cached_value: str | None = None
    cached_status: Literal["absent", "potentially_stale"] | None = None
    merged_anchor: str | None = None
    box: tuple[float, float, float, float] | None = None
    warnings: list[str] = Field(default_factory=list)


class Row(Contract):
    """Blank and repeated-header rows remain in their original positions."""

    row: int
    cells: list[Cell]
    blank: bool = False
    repeated_header: bool = False


class Table(Contract):
    """A source table/grid; no inference that rows describe business invoices."""

    source: SourceRef
    rows: list[Row]
    merged_ranges: list[str] = Field(default_factory=list)
    box: tuple[float, float, float, float] | None = None


class Engine(Contract):
    """Actual library/engine version and effective allowlisted configuration."""

    name: str
    version: str
    configuration: dict[str, Any] = Field(default_factory=dict)


class Intermediate(Contract):
    """Shared IR v1; null IDs explicitly mean an unbound standalone adapter call."""

    schema_version: Literal["1.0"] = "1.0"
    document_id: UUID | None = None
    unit_id: UUID | None = None
    source_name: str
    kind: str
    text_blocks: list[TextBlock] = Field(default_factory=list)
    tables: list[Table] = Field(default_factory=list)
    engines: list[Engine] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    quality: dict[str, Any] = Field(default_factory=dict)
    transforms: list[dict[str, Any]] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


def engine(name: str, **configuration: Any) -> Engine:
    """Record installed package versions, never an assumed dependency version."""
    return Engine(name=name, version=version(name), configuration=configuration)


def export_ir(data: Intermediate) -> dict[str, Any]:
    """Retain legacy aliases for existing artifact readers while exposing canonical IR fields."""
    result = data.model_dump(mode="json", by_alias=True, exclude_none=True)
    result["documentId"] = str(data.document_id) if data.document_id else None
    result["unitId"] = str(data.unit_id) if data.unit_id else None
    result["text"] = " ".join(block.text for block in data.text_blocks)
    result["regions"] = [{"text": block.text, "box": list(block.box)} for block in data.text_blocks]
    if data.tables:
        result["rows"] = result["tables"][0]["rows"]
    return result
