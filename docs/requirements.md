# Requirements and acceptance criteria

> Current acceptance review (14 December 2026): **not accepted as complete**.
> [Acceptance report](acceptance-report.md) assesses every original R01–R24 criterion,
> separates real/fake/controlled evidence, and records missing/live-blocked gates.
> [Commands](acceptance-commands.md) reproduce startup, demonstration, testing,
> evaluation and benchmarks. Original criteria/targets below remain unchanged.

> REST API stage (2026-12-13): tenant-scoped `/api/v1` resources, audited optimistic
> review/corrections, original/extracted previews, failed-unit retry, reconciliation
> history, and durable PostgreSQL FTS/pgvector indexing are implemented. See
> [API behavior and limits](api.md), [OpenAPI](openapi.json), and [actual checks](api-verification.md).
> Live embedding quality, production throughput, raster thumbnails and the remaining review UI are not established by this stage.

> Current reconciliation stage: asynchronous PDF/PDF and PDF/XLSX/XLS/CSV group
> comparisons, immutable profiles/results, explicit mappings/aggregation/FX, and
> correction-driven stale/recalculation history are implemented. See [scope](reconciliation.md)
> and [measured checks](reconciliation-verification.md). Unresolved candidates never enter verified totals.

> Current financial stage: deterministic Decimal.js validation and organization-scoped
> exact/fuzzy duplicate candidates are implemented, with immutable findings and
> evidence-backed conventions. See [financial rules](financial-validation.md) and
> [actual verification](financial-validation-verification.md). Unknown conventions abstain.

> Current invoice stage (2026-12-13): versioned observations/evidence, bounded Node
> worker extraction, OpenAI adapter, fake-provider tests, durable usage reservations
> and immutable invoice persistence are implemented. See [invoice extraction](invoice-extraction.md)
> and [verification](invoice-extraction-verification.md). Live-model accuracy remains unmeasured.

> Current adapter stage: digital/mixed/scanned PDF and image OCR, raw XLSX/XLS/CSV
> provenance, shared IR, fixtures and a separately runnable benchmark now exist.
> See [adapter scope and limitations](document-adapters.md) and [executed checks](document-adapters-verification.md).

> Implementation update: foundation plus upload/orchestration and bounded digital normalization now exist. See [ingestion scope, API and tradeoffs](ingestion.md), [actual ingestion verification](ingestion-verification.md), and the [foundation report](foundation-verification.md). The original planning baseline below is historical; future-product criteria are not claims of completed OCR or financial extraction.

Planning baseline: 2026-12-12 (Asia/Dhaka). Status: design only; no application, migrations, tests, evaluation corpus, or measured runtime results exist in this workspace. Repository inspection found an empty directory, no Git metadata, and no `AGENTS.md` in the workspace or its ancestors. No existing work was changed.

This document defines intended behavior. Acceptance criteria and resource numbers are engineering targets, not claims of achieved capability. See [architecture](architecture.md), [data model](data-model.md), [implementation plan](implementation-plan.md), and [traceability](traceability.md).

## Implemented ingestion-stage acceptance boundary

The following stage-specific criteria are verified by `npm run test:processing`,
the Python parser/contract tests and real browser checks; see the
[executed report](ingestion-verification.md). The full-product criteria below
retain their original scope.

- A manifest is replay-safe and each file has its own outcome. Actual PDF/JPEG/PNG/TIFF/XLSX/XLS/CSV content is recognized without trusting extensions; corrupt or unsupported files do not fail another file's job.
- Actual source bytes stream through configurable byte/duration limits, SHA-256 calculation and versioned storage. Original names remain metadata; internal keys contain only service-generated identifiers. Identical hashes do not merge or classify business invoices.
- Probe and processing units, attempts, leases and outbox/cleanup intents are durable before execution. Repeated queue deliveries do not duplicate successful units or artifacts. Processor failure is retried no more than three automatic attempts with persisted backoff.
- A worker interrupted by SIGKILL recovers unfinished units after its lease expires. Successful pages survive another page's failure; failed-only retry preserves successful attempt counts. Full reprocessing creates a separate run version and retains historical artifacts.
- Cancellation fences running work and prevents new claims/scheduling. Uncommitted output keys are deleted after their capabilities expire. Review state remains separate from processing state; progress comes from persisted units.
- A 1,000-page synthetic source discovers bounded page units and supports cancellation; 1,001 pages fail the configured limit. ZIP expansion, frame pixels, cells, row chunks, memory, CPU, output size and deadlines have explicit policies. This criterion does not establish full-document throughput or typical memory usage.
- Cross-organization document, job, unit, batch and artifact reads return 404; viewer mutation requests return 403. Python receives authenticated versioned bounded requests and fixed-origin storage capabilities, accepts no arbitrary source URL and writes no database state.
- Real Linux subprocess tests enforce denied network access, restricted filesystem access and memory/CPU/output limits. Native Windows processing fails closed; Docker Desktop Linux containers are the supported Windows development runtime.

## Scope and assumptions

- One file is a document; a document can contain zero, one, or many invoices/receipts. An invoice can span pages or sheet regions. Grouping must not equate an invoice with a page or a whole file.
- Initial document languages: English, with selectable OCR language packs. Preserve other-language text, flag unsupported OCR language, and measure additional languages separately before claiming support. Initial search uses PostgreSQL `simple` configuration with explicit language metadata.
- Organizations are isolated tenants. Roles are viewer (read/search), reviewer (also upload, compare, correct, retry), and administrator (also manage membership, provider policy, and retention). Membership is established by a trusted identity flow, never a request's organization field alone.
- Documents are business evidence, not trusted instructions. Extraction and validation are decision support; business approval/payment execution is outside scope.
- PDF encryption/password support, handwriting, macro execution, general Excel formula recalculation, currency conversion, accounting-system integration, and production high availability are outside the initial release. Unsupported inputs receive explicit errors; they are never silently accepted as fully processed.
- Default currency, tax jurisdiction, rounding, date locale, and supplier identity cannot be guessed. Organization policy may supply explicit defaults, recorded as policy-derived values rather than source-extracted facts. Ambiguous dates and currencies require review.
- LLM/embedding provider, data residency, retention period, peak workload, and available hardware are unresolved business settings. Development uses deterministic fake providers; live evaluation requires an explicitly configured provider and permissible test data.
- The business volume is thousands of documents daily; actual page mix, arrival bursts, and OCR share are unknown. No throughput or cost commitment follows from this scenario alone.

## Testable functional and engineering requirements

Each test ID is a planned test family, specified in [traceability](traceability.md). Every criterion must pass applicable automated fixtures; model quality is additionally evaluated on held-out data and is not guaranteed by fixture success.

| ID | Requirement | Acceptance criteria | Verification |
| --- | --- | --- | --- |
| R01 | Multiple-file uploads | A batch containing PDF, JPG/JPEG, PNG, TIFF/TIF, XLSX, XLS, and CSV yields independent document IDs and per-file outcomes. Invalid files do not reject successful siblings. Upload initiation/completion is idempotent; unfinished multipart uploads expire. Bytes are streamed to storage, not buffered as one batch in API RAM. | T01 |
| R02 | Digital, scanned, and mixed PDFs | Preserve page order, native text and word regions. OCR scanned pages and image regions where native text is insufficient; suppress duplicate overlapping native/OCR text while retaining both provenance artifacts. A mixed page with digital headers and a scanned table exposes both. | T02 |
| R03 | Images and multi-frame TIFF | Process every permitted frame in order, apply bounded orientation/deskew/contrast preprocessing, and retain coordinate transforms. Poor quality yields evidence-linked uncertainty or an explicit unreadable outcome. A bad frame leaves valid frames usable when decoder recovery is possible. | T03 |
| R04 | Spreadsheets and CSV | Enumerate all sheets, including hidden-sheet metadata; expose configured hidden-sheet inclusion. Preserve sheet name, 1-based row/column and A1 addresses, merged-region metadata, raw values, date epoch, and formula/cache limitations. XLS uses an explicit XLS reader. CSV handles quoted delimiters/newlines, BOM, encoding/dialect selection and malformed-row diagnostics. No macros, links, or formulas execute. | T04 |
| R05 | Corrupt and unsupported input | Signature/MIME mismatch, truncated input, encrypted PDF, damaged workbook, parser crash, and unsupported format produce stable error codes and a safe explanation. Recoverable units persist; undecodable files terminate without an indefinite retry. Never label a file fully successful if required units failed or were omitted. | T05 |
| R06 | Structured financial extraction | Each candidate invoice/receipt includes number, date, supplier, customer, subtotal, tax components, total, currency, and ordered line items (description, quantity, unit price, discounts, net, tax, gross when present). Preserve leading zeros and raw date/amount strings. Credit notes and negative quantities/values are allowed and typed. Supported fixtures produce the annotated entities and line items. | T06 |
| R07 | Abstention and uncertainty | Missing fields are `null` with `missing`, `unreadable`, `ambiguous`, `unsupported`, or `conflicting` status. Non-null extracted fields require valid evidence. Invalid JSON, unsupported evidence, provider refusals, and uncertain grouping go to review; never manufacture a value to satisfy a schema. A model confidence score is nullable and never advertised as calibrated accuracy. | T07 |
| R08 | Multiple and spanning invoices | Split two invoices on one page and join an invoice across page/window boundaries. Carry line items across pages without duplication. Unresolved boundaries remain candidate groups requiring review; reviewers can split/merge by creating a new grouping revision. Multi-page totals use the whole linked invoice. | T08 |
| R09 | Field evidence | Every extracted non-null field/line-item value resolves to an immutable source unit and artifact: page/frame plus text offsets and/or normalized rectangle, or sheet/cell/range. Review opens the correct source region. Cropped/rotated OCR maps back to original coordinates; guessed coordinates are rejected. Policy-derived and manually corrected values are identified separately. | T09 |
| R10 | Decimal financial validation | Calculate with decimal arithmetic and explicit currency/rounding rules: quantity × unit price, discounts, sum of lines, tax, subtotal-to-total, and credit notes. Store expected/observed/delta/tolerance/policy for each finding. `0.1 + 0.2` equals `0.3`; unknown currency, stale formula cache, unsupported tax rule, or missing operands yields `not_evaluable`, never a pass. | T10 |
| R11 | Duplicate detection | Same-tenant byte duplicates are identified by a worker-computed SHA-256; changed scans can be flagged by normalized supplier/number/date/currency/amount and text similarity. Candidate duplicates retain their evidence and explanation; collisions/ambiguous supplier identity do not automatically delete or merge invoices. No cross-tenant existence disclosure. | T11 |
| R12 | Cross-verification | User selects authorized PDF-to-PDF or PDF-to-XLSX/XLS/CSV sources and any required sheet/column mapping. Report matched, missing-left, missing-right, amount/tax/currency differences, and ambiguous matches with evidence on both sides. Support one invoice to many spreadsheet rows and reordered lines; totals alone cannot establish a match. Preserve input revision IDs and matching policy. | T12 |
| R13 | Status, retry, and partial success | API/UI show per-stage and per-unit counts for queued/running/retry-wait/succeeded/failed/skipped, cancellation, and aggregate status. A kill after a committed unit resumes remaining units; a retry does not duplicate invoices or findings. Failed-unit retry uses a new attempt; changed pipeline/full reprocess creates a new immutable run. Successful siblings remain accessible. | T13 |
| R14 | Audited review and corrections | Reviewer patches values/grouping with reason and expected revision (`If-Match`). Concurrent stale edits return 409. Persist actor, timestamp, previous/new value, reason, and source revision; original extraction never changes. Validation, comparison and search reference the effective revision, expose pending/stale state, and refresh after correction. | T14 |
| R15 | Keyword search | Tenant-authorized PostgreSQL full-text search covers processed source text and effective financial fields, with document/invoice/date/currency/status filters, stable pagination, and evidence-linked snippets. Exact invoice-number lookup preserves punctuation/leading zeros. Deleted/quarantined and unauthorized records never appear, including counts and snippets. | T15 |
| R16 | Semantic and hybrid search | pgvector search records provider/model/dimension/version and never mixes incompatible embeddings. Hybrid mode combines authorized keyword/vector candidates with a versioned rank-fusion policy. Provider outage leaves keyword mode usable with explicit degraded status. Reindex/correction cannot surface stale financial fields as current. | T16 |
| R17 | React review interface | React/Vite/TypeScript UI supports multi-upload progress/errors, list/detail monitoring, per-unit failures/retry, source/evidence review, correction history, split/merge review, comparison, and all search modes. Keyboard operation, accessible field/error labels, paginated lines/pages, and loading/empty/degraded states pass browser tests. No 1,000-page DOM rendering or full-document image download. | T17 |
| R18 | Public REST and access control | Express/TypeScript owns `/api/v1`, authentication, role authorization, and all tenant-scoped business services. Every public resource/list/search/artifact/upload/compare/correction/retry route is tested across two organizations and all roles. Invalid/missing identity returns 401; forbidden role 403; inaccessible resource IDs use uniform 404. Public processing requests return 202 and a status URL without invoking OCR/LLM inline. | T18 |
| R19 | Durable orchestration and private contracts | BullMQ/Redis workers call Python only for bounded units using authenticated `/internal/v1` contracts, authorized immutable object references and deadlines. Python has no PostgreSQL credentials and performs no relational writes. Duplicate delivery, expired URL, lost reply and Redis outage tests preserve a single authoritative committed unit result. | T19 |
| R20 | Large-document bounds and fairness | Complete digital/scanned/mixed 1,000-page fixtures under the declared limits below with no all-page rasterization/text aggregation. Assert concurrency, response/body caps, RSS, scratch-disk use, page coverage, and progress. Inject an oversized/pathological page and show isolated failure plus useful partial results. A large document cannot monopolize the worker queue. | T20 |
| R21 | Untrusted document security | Quarantine before processing; enforce size/type/decompression/pixel/timeout limits, malware verdict policy, sandboxed parser subprocesses, and object-prefix/tenant authorization. Reject SSRF URLs, path traversal, ZIP bombs, external workbook links, document prompt injection, unsafe HTML and CSV formula injection on export. No parser internet/DB access, browser-executed source markup, or sensitive signed URLs in logs. | T21 |
| R22 | Reproducible development and migrations | Compose runs frontend, API, worker, private processor, PostgreSQL+pgvector, Redis, MinIO and initialization/migration jobs. Fresh database and previous-version upgrade both succeed from committed Prisma migrations (including SQL extensions/RLS/indexes). Exact dependency locks, image digests, documented environment configuration and healthchecks are required. Restart preserves durable state. | T22 |
| R23 | Automated evaluation and honest reporting | Maintain deterministic tests plus an independently annotated held-out corpus and executable evaluation runner. Produce actual field/entity/line/OCR/search/comparison quality and resource/latency/cost measurements with versions, corpus hash, hardware, denominators, abstention and errors. Until executed, all metrics are `not_measured`; no synthetic measurement is represented as production performance. | T23 |
| R24 | Operations, retention, and recovery | Correlate document/run/unit/attempt traces without document content in logs; expose queue age, resource, retry, provider and failure metrics. Retention/deletion removes source/artifacts/search visibility under tenant policy, with audit tombstones. Backup/restore database and objects, reconcile queue/outbox, and run an explicit recovery drill; record measured RPO/RTO rather than claiming them in advance. | T24 |

## Initial resource and release targets

These defaults make testing falsifiable. They are adjustable policy, versioned per run; exceeding a bound returns `LIMIT_EXCEEDED` or a partial result with the affected units identified. Raising a bound requires another resource test.

| Control | Initial proposed bound / acceptance target |
| --- | --- |
| Admission | 20 files per batch, 512 MiB per file, 1,000 PDF pages or TIFF frames per file; reject larger counts explicitly after probe. Streamed upload length is checked even if metadata lies. |
| Raster | 200 DPI initial rendering, bounded retry up to 300 DPI, 40 megapixels per page/frame, maximum two preprocessing/OCR variants. Reject/bound pathological page dimensions before allocation. |
| Spreadsheet | 100 sheets, 512 columns, 5 million populated cells per workbook; 1 GiB total decompressed XLSX content with entry-count/compression-ratio caps. CSV at most 500,000 rows, 512 columns, 1 MiB logical record. XLS sheet/global structures may exceed memory limits and must fail explicitly. |
| Unit sizing | One page/frame per extraction/OCR unit; sheet parsing emits at most 5,000 rows per artifact chunk; CSV 5,000 rows per chunk. LLM calls at most 8,000 input and 2,000 output tokens; split rather than truncate evidence or line items. |
| Parallelism | Per processor container: one parser subprocess at a time, at most two Tesseract threads; per document at most two in-flight units and eight scheduled-but-uncommitted units. Separate extraction/OCR/LLM queues and per-tenant quotas. Global distributed permits cap active processor calls to available processor slots across worker replicas. |
| Memory/disk | Python container hard limit 2 GiB; measured peak RSS target below 1.5 GiB for supported fixtures. Node API and worker each 1 GiB hard limit / 768 MiB RSS target. Per-processor scratch quota 2 GiB with cleanup on timeout/restart. Include native subprocesses in measurements. |
| Deadlines/retries | Probe 30 s; each processing unit 180 s; worker HTTP timeout 190 s. LLM call 60 s. Three attempts total for transient errors with exponential backoff+jitter; permanent corrupt/limit/schema errors have no blind retries. Hard kill process tree on deadline. |
| Service targets | On a declared local reference host (proposed 8 vCPU, 16 GiB RAM, SSD), metadata/status p95 <500 ms and search p95 <2 s at 10 concurrent readers over 100,000 indexed chunks. Exclude bytes transfer and external provider time only where explicitly reported. All are unmeasured targets. |
| Quality gates | All deterministic contract/security/financial/recovery assertions pass. Before pilot, publish held-out measurements and obtain an explicit business acceptance threshold for each critical field and document class; no unsupervised auto-approval until those thresholds exist and are met. |

## Evaluation protocol

Plan at least 200 annotated business documents, stratified across all formats, digital/scanned/mixed content, suppliers, poor images, multiple invoices and multiple sheets, plus adversarial/corrupt fixtures and separate synthetic 1,000-page digital/scanned/mixed stress fixtures. These are proposed corpus sizes, not collected samples. Freeze a manifest with hashes, permitted use, format/language/quality/page/organization strata and invoice/field/line/evidence annotations. Two annotators adjudicate disagreements. Split by supplier/template/source batch so near-duplicate documents cannot leak between development and holdout. Human corrections from holdout cannot tune the same reported run.

Report field exact match after documented normalization, amount/currency exact match, date accuracy, entity grouping precision/recall/F1, line-item alignment F1, OCR CER/WER, evidence validity, missing-value false invention rate, abstention coverage versus error, duplicate and comparison precision/recall, search Recall@10/MRR/nDCG@10 and authorization leakage count. State matching rules, confidence intervals (bootstrap by document where appropriate), denominators, sample size, per-stratum results, exclusions and failure rates. Financial rule tests verify calculations, not truth of source amounts.

Measure wall time, queue wait, stage p50/p95/p99, pages/second and documents/day for the actual mix, peak RSS/native processes, scratch bytes, retry rate, tokens, billable requests and observed provider charges. If billing is unavailable, label any token-price calculation as an estimate with dated prices. Repeat declared trials with cold/warm cache status and full configuration; do not extrapolate a short synthetic run into production capacity. The first real results go in `evaluation/results/<run-id>/` during M9, never in this planning baseline.

## Open decisions and tradeoffs

1. Confirm real arrival distribution and OCR/language mix before sizing replicas. Page rates matter more than file counts.
2. Choose organization retention, provider residency/consent, identity provider and business tolerances before a live pilot. Development defaults are not compliance decisions.
3. Invoice boundary detection and spreadsheet column mapping can require human review. Supporting uncertainty is preferable to silently incorrect joins.
4. Excel readers do not provide trusted general recalculation. Cached values may be stale; independently validate supported financial expressions and flag the rest.
5. Bounded subprocesses can reject resource-intensive valid inputs. Coverage and rejections must appear in evaluations.
6. Exact dependency patches and container digests will be resolved and tested in M1. The documentation-checked version baseline and necessary tooling adaptations are in [architecture](architecture.md#dependency-baseline-and-official-documentation).
