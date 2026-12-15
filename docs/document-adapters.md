# Document-processing adapters

The processing service now produces a shared, versioned raw-document
representation for digital/scanned PDFs, JPG/PNG/TIFF, XLSX/XLS and CSV. It does
not interpret spreadsheet rows as invoices or populate financial fields.
See [executed verification](document-adapters-verification.md) for measurements
and failures resolved during implementation.

## Contracts and boundaries

The existing private RPC remains version 2. New allowlisted `options.adapter`
settings are additive; existing requests receive defaults. The worker binds source
document/unit IDs and the original filename, verifies artifact hashes and versions,
then validates the entire IR before committing through Node business services.
Python has no database or BullMQ access. New runs are labeled `adapters-v1`;
normalized artifacts have schema version `ir-1.0`. Existing successful artifacts
remain immutable. Full reprocessing creates a new run over the same source.

The shared schema is
[`packages/contracts/ir/v1/intermediate.schema.json`](../packages/contracts/ir/v1/intermediate.schema.json).
TypeScript runtime schemas and Python models validate equivalent wire data. Run
`npx tsx scripts/export-processing-contracts.ts` after changing the TypeScript
contracts. Cross-language fixture tests validate Python artifacts against the
exported JSON Schema. The representation contains:

- `documentId`, `unitId`, `sourceName`, `schemaVersion` and unit kind. Standalone
  library calls without identity explicitly use null IDs; persisted worker results
  require IDs matching the authorized request.
- `textBlocks`: observed digital/OCR text, source-normalized boxes, OCR polygons,
  method, native confidence when available, and page/frame references.
- `tables`: raw grids, rows, cells, blank/repeated-header flags, merged ranges and
  source references. Cells retain raw values, storage lexemes, number formats,
  separate formulas/tokens/caches, optional safe normalization and warnings.
- Engine/library versions, effective configuration, quality statistics, transforms,
  metadata and processing warnings. There are no guessed financial classifications.

The `text`, `regions` and `rows` compatibility views remain for existing artifact
readers. Consumers must select the text or table view for their task; concatenating
both would repeat the same underlying table observations.

## PDFs

Each request selects exactly one page. PDFium probes page count and renders only
the requested page when OCR is needed. pdfplumber selects that page for words,
coordinates and ruled-table extraction. Digital overprint characters are deduped.
Source page rotation and MediaBox dimensions are recorded; source coordinates use
the displayed, rotated MediaBox with normalized top-left origin. The render crop
is aligned to that MediaBox before digital masking and OCR.

OCR candidates are identified from missing/sparse/unreliable digital text and
embedded raster regions. The adapter runs at most one main OCR pass on a bounded
page raster, plus an optional orientation pass. It masks existing digital words
and suppresses overlapping OCR observations, preserving a single text view for
mixed digital/scanned pages and pre-existing text layers. Sparse or suspect text
can still require review; layout detection and geometric masking are heuristics,
not an accuracy guarantee.

Blank pages return no invented text and a warning. Password-protected PDFs fail
with `ENCRYPTED_DOCUMENT`; this implementation does not accept password secrets in
processing requests. Unreadable structure, invalid page ordinals, oversized raster
dimensions and per-page time/resource failures are explicit. Digital observations
survive OCR-only failure when available, with an incomplete-OCR warning. Node's
independent units retain successful pages when another page fails.

No path renders every page into a list. PDF page-tree traversal can still revisit
document metadata for each unit, and a pathological individual page can exceed its
policy. Those cases fail within existing subprocess/container bounds. Exact
decoded-byte accounting for every native PDF filter remains outside this adapter.

## Images and OCR

JPG/PNG and one TIFF frame at a time use Pillow and Tesseract CLI. Originals are
never changed. Configurable steps include EXIF orientation, Tesseract OSD quarter
turns, bounded projection-profile deskew, grayscale/autocontrast or thresholding.
OSD confidence is a native heuristic score, not a probability. The default
orientation threshold is 3 and can be raised by policy.

The adapter composes inverse transforms for EXIF, orientation and deskew. Each OCR
word's four corners map back to the untouched source canvas; its axis-aligned box
is only the enclosing convenience view. Artifacts record source/processed sizes,
the inverse matrix and applied operations. PDF coordinates refer to the source
page; image coordinates refer to the original frame, before EXIF correction.

Tesseract uses an argument vector without a shell, allowlisted PSM/language values,
bounded output files and deadlines. It runs inside the same network-denied,
filesystem-restricted child process group as parsing. Cancellation/deadline kills
include OCR descendants. `/dev/null` permits only the read/write access needed for
subprocess stdio; source paths remain read-only and scratch is the writable area.

Artifacts record actual Tesseract version, OEM/PSM/language/output format and
preprocessing settings, source contrast/edge/ink statistics, orientation confidence,
accepted/rejected word counts and mean native confidence. Low-confidence words are
dropped with warnings. Blank or very low-signal images return no fabricated text;
nonblank content with no reliable recognition is `UNREADABLE_SOURCE`. Very low
source contrast is conservatively withheld even if aggressive enhancement might
produce characters. Missing/failed/timed-out engines produce explicit failures.
OCR words alone do not establish reliable table cells on scanned pages; scanned
table reconstruction is not inferred by this implementation.

## Spreadsheets

XLSX uses two read-only openpyxl streams for formulas and cached values, plus a
bounded defused-XML scan for raw lexemes, merged ranges and actual dimensions.
Incorrect declared worksheet dimensions do not silently discard cells. Workbook,
sheet, row, column and address provenance remains available. Readers close their
workbooks; selected chunks are bounded, while shared strings and repeated prefix
scans can still cost memory/time within policy.

XLS uses pinned xlrd 2.0.2, on-demand sheets and source formatting/date-system
metadata. Its public reader exposes cached values, not formula text. A BIFF8 record
adapter preserves exact formula RPN tokens and decompiles supported expressions
without evaluation. Unsupported/shared formula text remains absent with a warning
and preserved tokens. Pre-BIFF8 XLS is explicitly unsupported for this formula
provenance path. This is a deliberate limitation, not a claim of complete legacy
Excel coverage.

Formulas and caches are separate. Missing caches are flagged; every existing cache
is marked potentially stale because freshness cannot be proven. Array formulas
and serialized OOXML formula elements are preserved. XLSX macro payloads are
rejected; xlrd ignores XLS macro content. No formula, macro or external workbook
link is executed or fetched. Native cell errors and cached formula errors are
marked as errors, not converted into financial numbers.

Merged placeholders retain empty values and anchor addresses; no value is filled
across a range. Blank rows are retained. Repeated textual headers are marked using
a bounded heuristic and retained as raw rows. CSV records support quoted commas
and embedded newlines. UTF-8/BOM UTF-16 can be detected; CP1252 requires explicit
configuration. Other unsupported encodings fail explicitly. Supported delimiters
are comma, semicolon, tab and pipe, with restricted detection or explicit selection.

Numbers use Decimal strings. Native values and storage lexemes remain separate;
no precision beyond the source is invented. Locale-aware textual normalization
requires configured locale when separators are ambiguous. Ambiguous dates require
explicit date order. Leading-zero identifiers stay raw strings, and Excel's
fictitious 1900 leap day is flagged. Raw ingestion remains distinct from invoice
interpretation and financial validation.

## Configuration and local verification

Start using the documented Compose workflow (`npm run local:up`); Windows uses
Docker Desktop Linux containers for native parsing and OCR. The image already
installs Tesseract English and OSD data. Additional languages require installing
their trained-data packages in the image and selecting their language code.

New runs snapshot these environment settings in their persisted probe options;
discovered page/frame/chunk units inherit that snapshot:

| Setting                                              | Default                   |
| ---------------------------------------------------- | ------------------------- |
| `OCR_MODE`, `OCR_DPI`, `OCR_LANGUAGE`                | `auto`, `200`, `eng`      |
| `OCR_ORIENTATION`, `OCR_ORIENTATION_CONFIDENCE`      | `true`, `3`               |
| `OCR_DESKEW`, `OCR_PREPROCESS`, `OCR_MIN_CONFIDENCE` | `true`, `grayscale`, `40` |
| `CSV_ENCODING`, `CSV_DELIMITER`                      | `auto`, `auto`            |
| `SPREADSHEET_LOCALE`, `SPREADSHEET_DATE_ORDER`       | `neutral`, `iso`          |

The private contract additionally exposes validated PSM, deskew range and OCR
timeout controls. Existing file/pixel/row/output/memory/CPU/deadline bounds still
apply. A chunk exceeding its artifact budget fails explicitly; lower rows per
unit for wide workbooks. Reprocess with a new run after changing adapter policy.

```powershell
npm run check
npm run python:sync
npm run python:check
npm run test:adapters
```

The last command uses actual uploads, Redis/BullMQ, private processing, Tesseract,
versioned storage and Node commits; no OCR mock or fallback is substituted. The
[fixtures](../tests/fixtures/adapters/README.md) contain synthetic business data.
Regenerate missing fixtures with the locked dev environment:

```powershell
uv run --project services/document-processor --frozen python tests/fixtures/generate_adapters.py
```

## Separately runnable large-PDF benchmark

The production image includes `python -m document_processor.benchmark`. It creates
bounded page-unit subprocesses through the production sandbox entrypoint, writes
per-page JSONL outcomes, and records source hash, actual pages executed, failures,
wall time, configuration and sampled child-tree RSS. Default concurrency is one;
two is an explicit option and remains subject to the container memory limit.
Successful pages are counted even if other pages fail.

```powershell
New-Item -ItemType Directory -Force test-results | Out-Null
docker compose run --rm --no-deps --volume "${PWD}/test-results:/results" document-processor python -m document_processor.benchmark --generate-pages 1000 --generated-kind mixed --workers 1 --output /results/pdf-1000-mixed.json
```

Use `--generated-kind digital`, `scan` or `mixed` to declare the workload. For a
real local PDF, mount its directory read-only and use `--input /fixtures/input.pdf`
instead of `--generate-pages`. `--ocr-mode` and `--unit-timeout-seconds` are explicit
options. A digital-only benchmark does not measure scanned-PDF OCR performance.
Run in a separate container to avoid contending with the active private service.

RSS is sampled every 50 ms for each unit process and its OCR descendants. It can
miss short peaks and count shared pages twice; the reported maximum is per unit,
not total container memory or peak aggregate memory at concurrency two. Upload,
queue, source-cache and LLM overhead are excluded. A failed/interrupted run's JSONL
must not be described as a completed 1,000-page measurement. Small fixtures and the
eight-page smoke run establish no 1,000-page throughput, memory or accuracy result.

Wall time includes source generation (when requested), hashing, probing and page
execution. Hashing warms the filesystem cache. Host contention and warm/cold cache
state affect timings, so retain the workload/configuration and environment with
any published result.

## Documentation and dependency decisions

The implementation follows official [Tesseract CLI/TSV documentation](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html),
[pdfplumber page selection and coordinate APIs](https://github.com/jsvine/pdfplumber),
[PDFium rendering APIs](https://pypdfium2.readthedocs.io/en/stable/python_api.html),
[openpyxl read-only limitations](https://openpyxl.readthedocs.io/en/stable/optimized.html),
and [xlrd's documented formula limitations](https://xlrd.readthedocs.io/en/latest/).
Context7 was unavailable, so official documentation was consulted directly.
Existing parser versions were preserved; NumPy is now a direct runtime dependency
at the already-locked 2.5.5. Development-only ReportLab 4.5.1 and pypdf 7.3.1 create
test PDFs; they are excluded from the production image. Fixtures use pypdf's writer
ownership API required by version 7 and are actually parsed by the locked readers.
