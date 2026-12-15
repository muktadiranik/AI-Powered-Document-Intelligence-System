# Uploads and durable processing

> The [document-adapter stage](document-adapters.md) supersedes this delivery's
> OCR and spreadsheet-normalization limitations. Upload/orchestration behavior
> below remains in place; see [current verification](document-adapters-verification.md).

This stage implements ingestion and digital normalization. OCR, invoice grouping,
LLM extraction, financial duplicate detection and search indexing remain later
stages. Image units currently validate/decode a frame and return its dimensions;
they do not claim to recognize its text. No accuracy, throughput or cost claims
follow from the synthetic functional tests.

## Start and verify

Preserve an existing `.env`. For a new checkout:

```powershell
npm ci --ignore-scripts
npm run generate
npm run local:setup
npm run local:up
npm run local:token -- reviewer
```

Open `http://localhost:15173`, connect using the token, select several files and
upload. Inspect individual batch outcomes, run progress, attempts and normalized
artifacts. Supply a reason for cancellation, failed-unit retry or a new run version.
Viewer accounts may read authorized results; reviewer/admin accounts may write.
The browser keeps the token in memory.

```powershell
npm run check
npm run python:sync
npm run python:check
npm run test:integration
npm run test:processing
npx tsx scripts/processing-smoke.ts
npm run test:e2e
Get-Content scripts/sandbox-check.py -Raw | docker compose exec -T document-processor python -
```

`test:processing` deliberately kills and restarts this Compose project's worker.
It uses synthetic fixtures, an isolated temporary organization for access checks,
and retains synthetic run histories in the local organization for inspection.
It writes `test-results/processing-acceptance.json` only after all assertions pass.
Run fault suites sequentially against a disposable development deployment.
On Linux, replace the last command with
`docker compose exec -T document-processor python - < scripts/sandbox-check.py`.

## Public API

All paths below use `/api/v1` and require bearer authentication and active
organization membership. `X-Organization-Id` selects a membership; it cannot grant
membership. Reads of another organization's resources return 404. Mutation routes
require reviewer or admin. Money/quantity values, when present in later stages,
continue to use decimal strings; byte counts also serialize as strings.

| Method and path                 | Behavior                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /upload-batches`          | UUID `Idempotency-Key`; JSON `{files:[{clientId,name,byteLength}]}`. Creates a batch, independent documents, jobs, probe units, cleanup intents and deferred outbox rows in one transaction. Returns each file's admission outcome. Reusing a key with a different manifest returns 409.                                                                      |
| `PUT /documents/:id/content`    | Raw `application/octet-stream` body. Streams through an 8 KiB signature probe and SHA-256 meter into versioned storage. Requires exact manifest length. A sealed source is immutable; repeated PUT returns its existing result. Failed unsealed transfers can be retried with the same bytes while the run is active. Each transfer has a fresh internal key. |
| `GET /upload-batches/:id`       | Independent upload errors and processing statuses for all files.                                                                                                                                                                                                                                                                                              |
| `GET /documents/:id`            | Upload metadata, identical-content advisory, separate review state and current run progress.                                                                                                                                                                                                                                                                  |
| `GET /documents/:id/runs`       | Latest 50 historical run versions. Older known job IDs remain readable.                                                                                                                                                                                                                                                                                       |
| `GET /jobs/:id`                 | Run state and progress aggregated from persisted unit counts. Discovery is reported separately; failed discovery does not imply the whole source was processed.                                                                                                                                                                                               |
| `GET /jobs/:id/units?after=...` | Up to 50 units, artifact IDs and attempt history. Use `nextCursor` for subsequent pages.                                                                                                                                                                                                                                                                      |
| `POST /jobs/:id/cancel`         | `{reason}`; fences running attempts and stops scheduling queued units. Successful committed artifacts remain.                                                                                                                                                                                                                                                 |
| `POST /jobs/:id/retry-failed`   | `{reason}`; retry failed units in the current completed run, retaining successful units and historical attempts. Requires a sealed source.                                                                                                                                                                                                                    |
| `POST /documents/:id/reprocess` | `{reason}` and UUID `Idempotency-Key`; creates a new run version over the same immutable source, snapshots current resource policy, and cancels an older active run.                                                                                                                                                                                          |
| `GET /artifacts/:id`            | Authorized streaming JSON artifact read; does not expose storage credentials or capabilities.                                                                                                                                                                                                                                                                 |

Multiple uploads use a manifest plus independent streaming requests instead of a
multipart request. This is a deliberate adaptation of the original direct-to-S3
upload plan: Express can inspect content, hash the actual stream, and return file
outcomes independently without one long request spanning an entire batch. The
browser sends at most two files concurrently. Existing single-source versions are
never overwritten by a retry. There is no automatic merging of identical hashes
and no business-invoice duplicate classification in this stage.

Extensions and client MIME values are not authoritative. Node recognizes PDF,
JPEG, PNG, TIFF, OLE/XLS and ZIP/XLSX signatures, and screens UTF-8 CSV candidates.
Python then validates actual structure. ZIP alone does not establish XLSX; OOXML
members must be present and archive limits must pass. General binary files,
HTML-like content, encrypted PDFs/workbooks, macros and malformed sources fail
explicitly. CSV is UTF-8 with comma/semicolon/tab/pipe dialect detection and quoted
logical records. XLS exposes source cached values; XLSX formulas are returned as
raw strings and are never evaluated. Filenames are metadata only and are rendered
as text, never used as filesystem paths or storage keys.

## Durable state and recovery

PostgreSQL is authoritative. Jobs and units exist before dispatch; a processing
attempt, lease token and output-cleanup intent exist before the private HTTP call.
Node locks the run while claiming or committing a unit. A successful unit is
terminal within its run. Each artifact is tied to one unit with an immutable S3
version and independently checked SHA-256/byte length. A duplicate queue delivery
cannot create another attempt for an active or successful unit.

The outbox is replayed until the corresponding unit is committed or terminal.
Publication is not treated as completion. A crash between queue publication and
the SQL update can publish twice; database claims provide idempotence. Expired
leases record `WORKER_LOST`, invalidate the token and advance dispatch generation.
The next BullMQ ID includes that generation, so an old stalled transport task
cannot block the recovered attempt. Unclaimed tasks skipped for capacity remain
eligible for dispatch. BullMQ stalled-job handling is additional transport recovery.

At most three automatic attempts run per unit. Retryable storage/processor/crash
failures use persisted exponential backoff (1 s, 2 s plus up to 250 ms jitter);
the dispatch polling interval adds scheduling delay. Corrupt, unsupported,
resource-limit and deadline failures do not automatically retry. Manual retry
resets the current retry budget while retaining all attempts. Successful work is
retained when another page fails; the final state is `partially_succeeded` when
some processing units succeeded and some failed. Processing state is independent
of `reviewStatus`.

Cancellation locks the run and invalidates leases before returning. A worker polls
the persisted fence and aborts the private request, then sends an authenticated
attempt-specific cancellation request. Python kills the parser process group.
This is cooperative network cancellation, not an instantaneous distributed kill;
the processing deadline and lease fence remain the final bound if a worker or
connection disappears. Late results cannot commit after cancellation/replacement.

Unsealed transfer keys and every attempt output key have durable cleanup rows
created before bytes are written. Committed sources/artifacts become `retained`.
Uncommitted attempt keys are deleted after their signed capabilities and deadlines
have expired, including all exact-key versions and unfinished multipart uploads.
An idempotent cleanup retry is safe after a maintenance crash. Completed sources
and committed partial results are deliberately retained, not temporary artifacts.
The processor maintains a 512 MiB bounded immutable source cache in container
tmpfs; it evicts old entries under pressure, and container recreation clears it.

## Private contract and resource boundaries

Version 2 JSON Schemas live in `packages/contracts/processing/v2`; canonical Node
runtime schemas are in `packages/contracts/src/processing.ts`. Regenerate using
`npx tsx scripts/export-processing-contracts.ts`. Python validates the matching
Pydantic model before touching storage. Python never consumes BullMQ or writes
PostgreSQL. Version 1 capability diagnostics remain for the foundation check and
describe that legacy contract; worker readiness uses version 2 capabilities.

`POST /internal/v2/units` includes organization/document/job/unit/attempt IDs,
an idempotency key, format, one bounded unit option, an immutable source reference,
an attempt-scoped output reference and a complete resource-policy snapshot.
Responses contain matching IDs/key, structured status/error/retryability,
warnings, optional discovered structure, and a versioned hashed artifact reference.
`POST /internal/v2/cancel` targets one unit and attempt. Both POSTs require a
short-lived HS256 worker JWT bound to the exact body hash, unit and attempt IDs.
Private envelopes are capped at 32 KiB.

Storage references carry bucket/key/version and a short-lived S3 query capability,
not an arbitrary URL. Python constructs requests only against its configured
storage origin, validates tenant/attempt prefixes and source version binding,
disables redirects and environment proxy settings, and receives no S3 credentials.
MinIO joins the processor's private Docker network solely to serve these requests.
The supervisor alone downloads/uploads; parser children receive local paths and
policy without capabilities or service credentials.

Every parser unit executes in a fresh Linux subprocess with Landlock filesystem
access, seccomp network denial, address-space/CPU/file-size/FD limits, a bounded
environment, and a parent-enforced deadline. Docker additionally limits memory,
CPU, process count and temporary storage. Python fails closed when sandbox controls
are unavailable. On Windows use Docker Desktop Linux containers with WSL 2;
native Windows parsing through this private API is intentionally unsupported.
Host-side parser/unit tests work on Windows. Tesseract English/OSD and native
parser libraries are installed by the processor Dockerfile; OCR execution itself
belongs to the next stage.

| Setting                                                              | Default / hard envelope                                                                 |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `MAX_FILE_BYTES`, `MAX_BATCH_BYTES`, `MAX_FILES_PER_BATCH`           | 512 MiB/file, 1 GiB/batch, 20 files; request admission may be lowered                   |
| `MAX_PAGES`                                                          | 1,000 PDF pages or TIFF frames                                                          |
| `ROWS_PER_UNIT`                                                      | 500 rows, up to 5,000; one sheet per unit                                               |
| `MAX_ROWS`, `MAX_COLUMNS`, `MAX_SHEETS`, `MAX_CELLS`                 | 500,000 rows, 512 columns, 100 sheets, 5 million cells                                  |
| `MAX_DECOMPRESSED_BYTES`, `MAX_ZIP_ENTRIES`, `MAX_COMPRESSION_RATIO` | 512 MiB expanded OOXML/image budget, 10,000 ZIP members, 200 ratio                      |
| `MAX_PIXELS`, `MAX_CELL_CHARS`, `MAX_ARTIFACT_BYTES`                 | 40 million pixels, 32,768 chars/cell, 2 MiB artifact; oversized output fails explicitly |
| `UNIT_TIMEOUT_MS`, `PROCESSOR_MEMORY_BYTES`                          | 30 s including private download/parse/upload; 1 GiB child address space                 |
| `UPLOAD_TIMEOUT_MS`, `UPLOAD_START_TTL_MS`                           | 120 s transfer, 15 min to start; abandoned uploads become failed after dispatch resumes |
| `MAX_SCHEDULED_UNITS`, `MAX_IN_FLIGHT_PER_JOB`                       | 4 outstanding outbox units/run, 2 leased units/run                                      |
| `PROCESSOR_SLOTS`, `MAX_CONCURRENT_UPLOADS`                          | 1 global expiring Redis permit, 2 active streams/API process                            |
| `PROCESSOR_CACHE_BYTES`                                              | 512 MiB; accepted source size cannot exceed cache capacity                              |

These are enforceable engineering policy defaults, not benchmark measurements.
ZIP metadata and image dimensions are checked before expansion. Native PDF/XLS
allocation and malformed decoding are ultimately bounded by the subprocess and
container limits; there is no claim of exact per-filter decoded-byte accounting
for every native format. Spreadsheet readers may load shared strings or an XLS
sheet internally, so unusually complex files may fail safely at memory/time
limits even below advertised row counts. PDF normalization selects a single page
with pdfplumber; traversal still revisits the page tree per unit. Source caching
reduces repeated network downloads, not that parser traversal cost. No universal
1,000-page throughput or peak-memory benchmark has been established.

## Dependency verification and deviations

The foundation's pinned stack remains in use. AWS S3 `lib-storage` and presigner
versions match the installed client package and are recorded in `package-lock.json`.
PyJWT and defusedxml are locked in `uv.lock`; xlwt 1.3.0 is a development-only
synthetic XLS fixture writer, not a runtime parser. xlrd remains the XLS reader.
The official [AWS streaming upload API](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-lib-storage/),
[BullMQ idempotent-job guidance](https://docs.bullmq.io/patterns/idempotent-jobs),
[pdfplumber page selection and caching documentation](https://github.com/jsvine/pdfplumber),
[Linux Landlock documentation](https://docs.kernel.org/userspace-api/landlock.html),
and [xlwt package release](https://pypi.org/project/xlwt/) informed these choices.
Actual lock/install/build/native checks are recorded separately in the verification
report; documentation compatibility alone is not an executed test.
