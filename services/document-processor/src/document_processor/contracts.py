"""Version 2 processing contracts. Storage references contain no network URLs."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class Contract(BaseModel):
    """Strict camel-case wire format shared with Node."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Limits(Contract):
    """Hard upper bounds also apply when a caller supplies lower limits."""

    max_file_bytes: int = Field(ge=1, le=536870912)
    max_pages: int = Field(ge=1, le=1000)
    max_decompressed_bytes: int = Field(ge=1024, le=1073741824)
    max_zip_entries: int = Field(ge=1, le=10000)
    max_compression_ratio: float = Field(ge=1, le=1000)
    max_rows: int = Field(ge=1, le=500000)
    max_columns: int = Field(ge=1, le=512)
    max_sheets: int = Field(ge=1, le=100)
    max_cells: int = Field(ge=1, le=5000000)
    rows_per_unit: int = Field(ge=1, le=5000)
    max_pixels: int = Field(ge=1, le=40000000)
    max_artifact_bytes: int = Field(ge=4096, le=4194304)
    max_cell_chars: int = Field(ge=1, le=32768)
    duration_ms: int = Field(ge=1000, le=180000)
    memory_bytes: int = Field(ge=268435456, le=1610612736)


class StorageReference(Contract):
    """Capability for a key on the service's configured storage origin only."""

    bucket: str = Field(min_length=3, max_length=63)
    key: str = Field(max_length=512)
    authorization: str = Field(min_length=1, max_length=4096)
    expires_at: str


class Source(StorageReference):
    """Immutable source version and cryptographic content identity."""

    version_id: str = Field(min_length=1, max_length=200)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    byte_length: int = Field(gt=0, le=536870912)


class AdapterOptions(Contract):
    """Allowlisted parser settings; never arbitrary OCR arguments or executable formulas."""

    ocr_mode: Literal["auto", "always", "never"] = "auto"
    language: str = Field(default="eng", pattern=r"^[a-z]{3}(\+[a-z]{3}){0,4}$")
    dpi: int = Field(default=200, ge=72, le=300)
    psm: Literal[3, 6, 11] = 6
    orientation: bool = True
    orientation_confidence: float = Field(default=3, ge=0, le=100)
    deskew: bool = True
    max_skew_degrees: float = Field(default=5, ge=0, le=10)
    preprocess: Literal["none", "grayscale", "threshold"] = "grayscale"
    min_word_confidence: float = Field(default=40, ge=0, le=100)
    ocr_timeout_seconds: int = Field(default=20, ge=1, le=120)
    encoding: Literal["auto", "utf-8", "utf-16", "cp1252"] = "auto"
    delimiter: Literal["auto", ",", ";", "\t", "|"] = "auto"
    locale: Literal["neutral", "en-US", "de-DE", "fr-FR"] = "neutral"
    date_order: Literal["iso", "dmy", "mdy"] = "iso"


class UnitOptions(Contract):
    """One page/frame or a bounded range of sheet/CSV records."""

    kind: Literal["probe", "pdf_page", "image_frame", "sheet_chunk", "csv_chunk"]
    ordinal: int = Field(default=1, ge=1, le=1000)
    start_row: int = Field(default=1, ge=1, le=500000)
    row_count: int = Field(default=1, ge=1, le=5000)
    adapter: AdapterOptions = Field(default_factory=AdapterOptions)


class UnitRequest(Contract):
    """Authenticated, body-bound processing request from a Node worker."""

    contract_version: Literal["2.0"]
    organization_id: UUID
    document_id: UUID
    job_id: UUID
    unit_id: UUID
    attempt_id: UUID
    idempotency_key: str = Field(min_length=1, max_length=200)
    format: Literal["pdf", "jpeg", "png", "tiff", "xlsx", "xls", "csv"]
    source_name: str = Field(default="document", max_length=255)
    source: Source
    output: StorageReference
    options: UnitOptions
    limits: Limits


class CancelRequest(Contract):
    """Cancellation is scoped to one signed unit attempt."""

    contract_version: Literal["2.0"]
    unit_id: UUID
    attempt_id: UUID


class CacheEvictionRequest(CancelRequest):
    """A body-bound private capability to evict one immutable cached source."""

    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
