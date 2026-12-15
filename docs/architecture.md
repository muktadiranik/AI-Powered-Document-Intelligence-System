# Architecture and service contracts

> REST API implementation: [HTTP contracts](../apps/api/src/http-contracts.ts) drive runtime validation
> and generated OpenAPI. Controllers call [public application services](../packages/business/src/services/public-api.ts);
> search uses [shared tenant-scoped services](../packages/business/src/services/search.ts).
> Node workers consume a dedicated `api-work-v1` queue through the existing durable outbox;
> no public handler calls a parser or embedding provider. See [API data flow and tradeoffs](api.md).

> Reconciliation now uses a dedicated BullMQ queue and shared Node services:
> authorized source/version groups + profile → durable outbox → verified IR/field
> observations → deterministic matching → immutable results. PostgreSQL dependency
> triggers invalidate jobs when corrections/reprocessing supersede their inputs.
> See [service boundaries and contracts](reconciliation.md).

> Shared Node services now perform deterministic financial validation after extraction,
> without calling the LLM. Findings and versioned assessment snapshots are committed
> with audit events; duplicate retrieval uses tenant-scoped parameterized queries.
> See [financial boundaries and policies](financial-validation.md).

> Current invoice flow: explicit API request → extraction job/units and outbox →
> dedicated BullMQ worker → verified IR atoms and bounded inputs → provider structured
> output → Node evidence validation/checkpoint → conservative grouping → immutable
> invoice/line/evidence persistence. Python never calls the LLM or writes invoices.
> See [invoice service boundaries, limits and provider setup](invoice-extraction.md).

> The private Python service now executes focused PDF/image/OCR/spreadsheet adapters
> in bounded child process groups. Node verifies and validates IR v1 artifacts before
> persistence. See [adapter data flow and coordinate conventions](document-adapters.md).

> Implementation update: foundation plus upload/orchestration and bounded digital normalization now exist. The implemented flow is React → Express streaming upload → versioned storage → PostgreSQL outbox → BullMQ worker → bounded private Python unit → verified artifact → Node commit. See [ingestion service boundaries and deliberate deviations](ingestion.md) and [actual verification](ingestion-verification.md). The proposed future-product design below remains a planning baseline.

Planning baseline: 2026-12-12. Proposed design, not an implemented deployment. The workspace was empty and had no applicable `AGENTS.md`; no repository conventions or dependencies existed to preserve. Acceptance criteria live in [requirements](requirements.md); table definitions in [data model](data-model.md).

## Service boundaries

| Service | Owns | Credentials and exclusions |
| --- | --- | --- |
| React + Vite + TypeScript | Upload UX, processing monitor, evidence review/correction, comparisons and search | User session only; no DB/Redis/provider credentials. Fetches only authorized page/chunk previews. |
| Express + TypeScript API | Public REST, identity/session validation, organization membership/roles, admission, all business commands/queries | Node application DB role, narrowly scoped storage access; no OCR/LLM execution in handlers. |
| Node + TypeScript workers | BullMQ/Redis durable scheduling, outbox dispatch/reconciliation, processing calls, LLM and embedding adapters, shared domain services | DB role and scoped object access; provider secrets from secret config. Reauthorizes job tenant/document/run before each stage. |
| Shared Node packages | Tenant-scoped repositories; extraction commit, decimal validation, duplicate/match policy, revisions/corrections, indexing, authorization policy | Imported by API and workers; no HTTP controller logic. All relational writes pass through this layer. |
| Python private processor (FastAPI/Pydantic) | Probe, digital PDF extraction, rendering, OCR/image transforms, XLSX/XLS/CSV parsing in bounded subprocesses | No DB credentials, no queue, no user authentication, no LLM orchestration. Only signed object GET/PUT capabilities for that unit and worker service identity. |
| PostgreSQL + pgvector | Tenant relational state, immutable history, outbox/checkpoints, full-text and vector indexes | Separate migration owner and restricted application roles; Python cannot connect. |
| Redis + BullMQ | Job execution transport, rate/permit limits, retries and events | Private network, authenticated, AOF persistence, `noeviction`; PostgreSQL remains durable business/checkpoint authority. |
| S3-compatible storage (MinIO locally) | Quarantined originals, versioned sources, text/OCR/row artifacts, previews and evaluation artifacts | Private buckets and tenant/run/attempt prefixes. Opaque IDs, checksums and immutable object versions; no public bucket listing. |

```mermaid
flowchart LR
    UI[React web interface] --> API[Express REST API]
    UI -->|Scoped upload capability| S3[MinIO or S3]
    API --> DOMAIN[Shared Node business services]
    DOMAIN --> DB[(PostgreSQL and pgvector)]
    DB -->|Transactional outbox| W[Node workers]
    W <-->|BullMQ jobs| R[(Redis)]
    W --> DOMAIN
    W -->|Private bounded requests| PY[Python processor]
    PY <-->|Scoped artifact capabilities| S3
    W -->|Structured extraction and embeddings| LLM[Configured provider API]
    API -->|Authorized preview capabilities| UI
```

Only Node writes relational state, including processing results and artifact metadata. Python writes artifact bytes to preauthorized object locations and returns references; those writes are not database writes. Workers make all OCR/LLM decisions asynchronously after an API command has been durably accepted.

## End-to-end data flow

1. Authenticate through OIDC authorization-code+PKCE and a backend-managed HttpOnly/Secure/SameSite session; apply CSRF controls to state-changing cookie requests. Validate issuer/audience/expiry, and resolve current membership and active organization server-side. Development may use an explicit local identity stub bound to localhost; it must fail startup in production. Tenant switching requires membership validation.
2. `POST /api/v1/upload-batches` allocates tenant-prefixed immutable staging keys and constrained multipart/PUT capabilities for each file. The API never trusts user-supplied storage keys. Browser uploads files independently, then completes each upload. Validate content length/checksum metadata and seal the version; a worker verifies the actual hash, signature/type and malware verdict before parsing. Invalid files remain quarantined. Signed URLs can be reused until expiry, so completion binds an exact object version and further writes cannot change the run's source ([S3 presigned URL behavior](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)).
3. Completion transaction creates a `ProcessingRun`, initial probe unit and outbox event. Return 202 and status URL; an outbox dispatcher sends a deterministic BullMQ job. Dispatch after DB commit, never attempt an unreliable DB+Redis dual write.
4. Worker probes in Python with a 30-second budget: page/frame/sheet counts, dimensions, MIME and structural warnings. Oversize/encrypted/undecodable inputs receive typed errors. Enumerate units incrementally; never queue all raster work at once. Malware scanning happens in a separate restricted scanner stage under Node orchestration before the parser receives a source capability.
5. Python spools a bounded source to scratch or an immutable local cache keyed by checksum, opens it in a subprocess and processes a page/frame or bounded spreadsheet parse unit. PDF text/word regions are extracted; low-coverage pages or mixed-page regions are rendered and OCRed. Native and OCR layers are retained, deduplicated for reading order, and linked to original coordinates. Output goes to chunked artifacts, not a document-sized JSON response.
6. Worker validates the response contract, source version, hashes, unit coverage and artifact prefix, then atomically commits unit output/checkpoint and downstream outbox events. Late responses from expired attempt leases cannot commit. Discoverable successful artifacts without a DB commit are reconciled through a new authorized attempt, or garbage-collected later.
7. Ordered page/row artifacts feed a bounded invoice grouping stage: detect candidate starts/ends, split regions within a page, carry unresolved boundary state, and reconcile adjacent windows. Invoice membership stores regions, not just page intervals. A durable open-invoice state references earlier chunks rather than concatenating them. Invoices longer than the model context use per-region extraction and incremental line-item artifacts followed by bounded field reconciliation. Ambiguous starts/ends or conflicting headers are review findings; no forced invoice-per-file/page assumption.
8. Node worker calls the configured LLM adapter with bounded text/region inputs and permitted evidence IDs; no document tools or arbitrary URL access. Validate schema and evidence, record refusals/nulls and usage. Split at logical rows/regions to fit input/output limits; overflow creates more extraction units. Header reduction uses candidates plus evidence references; line items remain independently persisted and paginated. Never silently truncate a long invoice.
9. Shared Node services use decimal values to validate calculations; detect same-tenant duplicates and perform user-requested comparisons against pinned revisions. Missing or ambiguous operands and matches remain findings, not invented matches or zeros.
10. Worker builds source-text and effective-invoice search projections, keyword vectors and model-specific embeddings. API serves partial results with explicit coverage; UI paginates pages, invoices and lines and can open evidence. Corrections append revisions and revalidate/reindex affected data through the outbox.

## Bounded processing and durable execution

The [requirements resource table](requirements.md#initial-resource-and-release-targets) is the initial test profile. It is not measured capacity. Limits apply to native subprocesses as well as Python/Node runtimes.

- Maintain a database unit manifest and bounded scheduling cursor: at most eight outstanding units and two active units per document, capped by distributed processor permits. Weighted tenant round-robin dispatch and separate OCR/LLM queues prevent a 1,000-page upload from consuming every slot. Configure independent provider concurrency/token budgets and queue admission backpressure. A processor semaphore rejects overload (429) instead of unbounded request buffering.
- A processing request is synchronous only for its small unit; Python does not run a second durable job system. It reserves one subprocess slot, enforces a deadline and resource limits, then releases the slot. PDFium work uses processes, since concurrent PDFium threads are unsafe ([pypdfium2 API](https://pypdfium2.readthedocs.io/en/stable/python_api.html)). API cancellation/timeouts must terminate subprocess trees, not merely abandon an HTTP await.
- For PDFs, one page per unit bounds raster and text memory; close native page/bitmap/text handles and page caches after every unit. Opening/probing a huge or malformed PDF can itself consume memory: enforce container/process limits during probe as well, report failure, and do not claim all valid PDFs fit.
- XLSX uses openpyxl read-only iteration and closes workbooks; bounded row batches enter pandas for normalization. Global workbook/shared-string metadata can still be large. Apply compressed/decompressed limits and process RSS caps; never claim every XLSX read is constant-memory ([openpyxl optimized modes](https://openpyxl.readthedocs.io/en/stable/optimized.html)). XLS uses xlrd on-demand one sheet at a time, with explicit sheet/global allocation limits and release of resources ([xlrd on-demand](https://github.com/python-excel/xlrd/blob/master/docs/on_demand.rst)).
- A sheet parser may emit many 5,000-row artifacts within its 180-second unit budget. It returns a bounded manifest pointer and final row cursor; Node imports/checkpoints manifest entries in bounded transactions. On deadline, verified completed chunks can be committed with a `partial` response; otherwise scratch output is not authoritative. Resuming XLSX/XLS may reopen and skip previously committed rows; this is resumable output, not cheap random access. If replay exceeds budget repeatedly, mark the sheet for review/limit failure rather than an endless retry. CSV uses a pinned dialect/encoding and logical-record cursor; quoted multiline records cannot resume by arbitrary physical line offsets.
- Spool/cache source bytes once per processor when feasible; pin cache entries while in use, enforce quotas, and never cache credentials. Repeated source downloads and reopen/skip costs must appear in measurements. Cache loss affects performance only, not correctness.
- Job identity derives from tenant/run/unit/stage/input checksum/pipeline version. A unique DB constraint plus attempt lease/fencing token ensures one authoritative unit commit under at-least-once execution. Provider calls/artifact PUTs may occur more than once after lost replies; log duplicate usage rather than promise exactly-once billing.
- Dispatcher retries publication; DB uniqueness protects against job-ID reuse after BullMQ cleanup. A periodic reconciler recreates pending/missing transport jobs from DB state after Redis loss. AOF with `noeviction` is required, plus queue/error/age alerts and graceful shutdown ([BullMQ production guidance](https://docs.bullmq.io/guide/going-to-production)).
- Three attempts total for transient transport/429/5xx failures, with exponential backoff+jitter, Retry-After support and fresh capabilities. Permanent corruption, unsupported content and invalid contract responses terminate that unit; schema/LLM repair is a separate bounded, logged policy. Dead-letter/error details stay accessible; retry cannot overwrite the old result.
- Run states: `queued -> running -> succeeded | partial | failed | cancelled`. `partial` means useful committed output and at least one failed/omitted required unit. `succeeded` means processing completed, not that financial findings passed or a reviewer approved. Track review state and index state separately. An empty valid file is a completed run with `no_entities`; a corrupt file is failed. Cancellation fences commits, preserves prior units and releases permits.
- Stage dependencies reference a sealed generation manifest. One worker obtains a DB finalization lease, verifies all declared units terminal, and creates a grouping/index generation. Late retries create another generation rather than silently changing a finalized snapshot. Reprocessing uses a new run; failed-unit retries append attempts and a new result generation. UI shows which run/revision is active.

## Versioned private API

Contract source planned at `packages/contracts/processing/v1/*.schema.json`, generated TypeScript and Pydantic types, plus paired golden request/response fixtures. Breaking changes require `/internal/v2`; within v1 add only optional fields. Both languages validate schemas, enums, bounds and unknown-field policy in CI.

| Endpoint | Bounded work |
| --- | --- |
| `POST /internal/v1/probe` | Inspect one immutable source, counts/dimensions/manifest metadata only. |
| `POST /internal/v1/pdf-page` | One page native extraction/render/OCR under explicit mode and raster limits. |
| `POST /internal/v1/image-frame` | One JPG/PNG/TIFF frame, orientation/preprocessing/OCR. |
| `POST /internal/v1/sheet-chunk` | One sheet parse budget, bounded row chunks and continuation cursor. |
| `POST /internal/v1/csv-chunk` | Bounded logical records with pinned encoding/dialect and continuation cursor. |

Illustrative envelope; IDs and hashes below are placeholders, not valid fixtures:

```json
{
  "contractVersion": "1.0",
  "requestId": "opaque-id",
  "organizationId": "org-id",
  "documentId": "doc-id",
  "runId": "run-id",
  "unitId": "unit-id",
  "attemptId": "attempt-id",
  "leaseToken": "opaque-fencing-token",
  "source": {
    "objectId": "object-id", "versionId": "sealed-version",
    "sha256": "64-hex-characters", "byteLength": 12345,
    "getUrl": "https://allowed-storage-host/signed-capability"
  },
  "unit": { "kind": "pdf_page", "page": 1 },
  "limits": { "deadlineMs": 180000, "maxPixels": 40000000 },
  "outputs": [{ "kind": "text_regions", "putUrl": "https://allowed-storage-host/scoped-put" }],
  "pipelineVersion": "pipeline-version"
}
```

Use a worker service JWT with audience, issuer, expiry, request binding and tenant/run/unit scope (mTLS additionally in production). API clients cannot choose signed source/output locations. Python checks HTTPS/allowed storage origin, method, expiry and exact allowed key prefix; reject redirects, userinfo, arbitrary hostnames/IPs and filesystem paths. Local HTTP is a development-only allowlisted endpoint. No arbitrary object URL fetch is permitted. Worker refreshes capabilities for retries; Python cannot mint them.

Response envelope includes `contractVersion`, request/run/unit/attempt IDs, input hash/version, `status` (`success|partial|error`), actual page/frame/row coverage, `continuation`, `processorVersion`, `artifactsManifest` (authorized object ID/key/version, SHA-256, size, media type and schema version), warnings, per-unit typed errors, and elapsed/resource counters. Manifest entries carry bounded chunk coverage; the JSON body is capped at 1 MiB and manifests are streamed/validated with an entry cap. Artifact uploads use separately authorized output capabilities, a manifest written last, and deterministic attempt prefixes. A missing/incomplete manifest is not a successful result. Node verifies artifacts exist and hashes match before commit.

Error codes include `UNSUPPORTED_FORMAT`, `ENCRYPTED_DOCUMENT`, `CORRUPT_INPUT`, `UNREADABLE_REGION`, `LIMIT_EXCEEDED`, `DEADLINE_EXCEEDED`, `CAPABILITY_EXPIRED`, `INVALID_SOURCE`, `PROCESSOR_OVERLOADED`, `CONTRACT_MISMATCH` and `PROCESSOR_CRASH`. HTTP 400/401/403/413/422/429/5xx distinguish transport/admission failures; accepted processing envelopes additionally describe unit outcomes. Neither provider tokens nor signed URLs appear in persisted job payloads, error messages or logs. Redis jobs contain opaque IDs, not document text.

## Extraction, financial policy, and comparison

The worker's provider interface exposes structured extraction and embedding separately, configured by organization policy: endpoint allowlist, model identifier, secret reference, timeouts, token/concurrency limits, schema mode, embedding dimension, residency and retention setting. Do not assume every 'OpenAI-compatible' endpoint implements JSON Schema or identical usage semantics. Run provider capability fixtures, validate all responses locally, and record adapter/model/prompt/schema versions. Use an explicit fake provider for tests; a disabled provider yields reviewable partial extraction and keyword search.

LLM outputs reference only supplied region/cell IDs and quoted spans. Node verifies references and quoted text, but evidence existence does not prove semantic correctness. Deterministic rules parse obvious identifiers/amounts; conflicting source candidates remain visible. Model self-reported confidence is advisory. Prompt injection text is data; no tools, SQL generation, dynamic callbacks, or retrieved instructions are executed.

Node owns Decimal-based normalization and validation. Use canonical decimal strings at interfaces and PostgreSQL `numeric`, never JavaScript `number`/binary float for financial operations. Retain original strings and numeric-cell precision limitations; source floats cannot recover lost precision. Version currency minor units, locale, tax inclusive/exclusive rules, per-line/invoice rounding, discounts, shipping and withholding support. Unconfigured rules produce `not_evaluable`. A validation pass verifies arithmetic consistency only.

Comparison is an asynchronous command pinning left/right effective revisions and mappings. First match normalized invoice identity and currency, then line identifiers/description/quantity/price within policy tolerances. Aggregate many spreadsheet rows when the declared mapping requires it; enforce match cardinalities and prohibit accidental double use. Ties stay ambiguous. Record both-side evidence, exact deltas and rule version. Compare original source text as a separate layer; semantic similarity is a candidate signal, never proof of financial equivalence.

## Public REST and UI

All routes below are planned under `/api/v1`; pagination uses opaque cursors, query/body limits, stable sort keys and bounded page sizes. Publish an OpenAPI contract in M2. Errors include stable `code`, safe message and correlation ID; mutation idempotency keys bind tenant+actor+route+request hash, returning 409 on conflicting reuse.

| Routes | Behavior / minimum role |
| --- | --- |
| `POST /upload-batches`, `POST /documents/:id/upload-complete` | Per-file admission/completion; reviewer; processing command returns 202. |
| `GET /documents`, `GET /documents/:id`, `GET /documents/:id/runs`, `GET /runs/:id/units` | Paginated status, partial coverage and safe failure details; viewer. |
| `POST /documents/:id/reprocess`, `POST /runs/:id/retry`, `POST /runs/:id/cancel` | New run or bounded failed-unit attempts; reviewer. |
| `GET /documents/:id/invoices`, `GET /invoices/:id`, `GET /invoices/:id/history` | Snapshot/review state/lines/findings with pagination; viewer. |
| `PATCH /invoices/:id`, `POST /documents/:id/grouping-revisions` | If-Match, reason, schema validation; audited field edits and split/merge; reviewer. |
| `POST /comparisons`, `GET /comparisons/:id` | Authorized source revisions, mappings, async differences with evidence; reviewer for creation, viewer for reading. |
| `GET /search?mode=keyword|semantic|hybrid` | Tenant-filtered current projections; viewer. Semantic query embedding is queued/cached and returns 202 on cache miss, followed by search-task polling; no inline LLM/embedding provider call. |
| `GET /search-tasks/:id` | Ready/degraded/failed state and paginated results bound to requester/tenant/query and index generation. |
| `GET /artifacts/:id/access` | Revalidate tenant/role/retention, issue short-lived preview/read capability; viewer. Never expose raw quarantine as inline active content. |
| `DELETE /documents/:id`, membership/provider-policy routes | Administrator; audited retention-aware deletion/configuration. |

React polls status with bounded intervals/backoff (SSE is optional later). Review presents source and candidate/effective values, null reasons and evidence, uncertain grouping, financial findings and duplicate candidates. Corrections wait for persisted revision IDs and expose indexing/validation pending state. Source previews are safe generated images/text; source downloads use attachment content disposition. CSV exports, if introduced, escape formula-leading cells.

## Search and tenant isolation

Build `SearchChunk` source-text records and separate effective-invoice projection records. Keep source wording available after correction, labeled as source rather than current invoice value. Query financial filters against the current revision in PostgreSQL; suppress stale financial projection generations until rebuilt. Each result carries document/invoice/run/revision/evidence and coverage/index status.

Keyword retrieval uses PostgreSQL `tsvector`, GIN, parameterized `websearch_to_tsquery`, and a separate normalized invoice-number index. Semantic retrieval uses pgvector cosine search; begin with exact distance within tenant for correctness, add HNSW after measuring recall and filtered plans. ANN filtering can reduce returned candidates, so evaluate selective tenant/status filters against an exact baseline and use bounded iterative scans/fallbacks ([pgvector documentation](https://github.com/pgvector/pgvector)). Hybrid uses reciprocal rank fusion with a versioned candidate limit and constant (initial proposal: 100 candidates each, k=60). Ranking settings are targets to evaluate, not measured improvements.

Every SQL candidate query contains organization/access/deletion constraints before any results/counts/snippets are returned. Application scoping is reinforced by PostgreSQL RLS using transaction-local tenant context; pooled sessions never retain context across tenants. Workers set tenant context per transaction and use no global bypass role. Composite tenant foreign keys prevent cross-tenant relationships. Artifact keys alone are not authorization.

## Security, deployment, and operations

Compose is a local development environment, not a production HA claim. Services: `web`, `api`, `worker`, `processor`, `scanner`, `postgres`, `redis`, `minio`, and one-shot migration/bucket-init jobs. Private services have no public host ports by default; developer inspection ports bind localhost through an opt-in profile. Only API/web and browser-required local storage endpoint are exposed. Healthchecks plus dependency readiness and completed migration jobs control startup, but runtime reconnect/reconciliation is still required ([Compose readiness](https://docs.docker.com/compose/how-tos/startup-order/)).

Use non-root containers, read-only root filesystems, bounded scratch volumes, dropped capabilities, process limits and no parser internet. Put the processor on an internal Compose network with only its worker/storage peers; network attachment alone is not a general egress firewall. The Python supervisor performs authorized storage I/O; parsing subprocesses receive local files and run without network access through an OS/container isolation mechanism validated in T21. Production network policy additionally restricts service peers and storage egress. Scanner signatures update through a separate controlled updater. Shell calls use fixed executable/argument arrays, never filenames as commands. Reject workbook external links and embedded content; no spreadsheet macros, PDF scripts or embedded executables run. MIME sniffing, decompression ceilings and subprocess isolation complement malware scanning. A scanner timeout is quarantine-pending, not a clean verdict.

Keep secrets in environment/secret mounts outside the repository; example config contains placeholders. Redact content and signed capabilities; trace opaque IDs, stages, resource and provider usage. Store retention class, object checksums and deletion tombstones; block reads/search first, then purge objects/projections asynchronously and reconcile retries. Audit retention may differ from source retention; legal holds must be configured before enabling a conflicting deletion policy. Back up DB and immutable objects together; restore and reconstruct queues from the DB. RPO/RTO, capacity, quality and cost remain unmeasured until a recorded drill/evaluation.

## Dependency baseline and official documentation

Official sources checked on 2026-12-12. Context7 tools were unavailable, so official documentation and maintainer package metadata were read directly. This is a documentation-level compatibility assessment, not an installed/resolved/tested dependency graph. M1 must resolve exact patches, commit Node/Python locks and image digests, scan advisories/licenses, and pass the cross-service smoke matrix before implementation depends on the selection. Never use floating `latest` in committed deployments. Upgrade unsupported/security-affected pins even within the selected family.

| Component | Selected planning baseline | Official evidence / compatibility consequence |
| --- | --- | --- |
| Node.js | 24.x LTS, minimum 24.11 | Explicitly supported by Prisma's Node 24 line and Vite's Node requirement. Conservative intersection rather than newest Node major; record exact security patch in M1. [Node release schedule](https://github.com/nodejs/Release), [Prisma requirements](https://docs.prisma.io/docs/orm/reference/system-requirements). |
| TypeScript / Express | TypeScript 5.9.x; Express 5.x with matching `@types/express` 5 and Node 24 types | TypeScript 5.9 is a deliberate initial compiler baseline, not a claim of newest release; Prisma requires TS 5.4+ and Express 5 requires Node 18+. Compile/type-check TS rather than relying on runtime stripping. Verify type/plugin peers at lock time. [TypeScript 5.9](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-9.html), [Prisma requirements](https://docs.prisma.io/docs/orm/reference/system-requirements), [Express support](https://expressjs.com/en/support/). |
| React / Vite | React/react-dom 19.3.x, Vite 8.x, `@vitejs/plugin-react` 6.x | React lists 19.3; Vite 8 is stable and ships React plugin 6. Node 24 satisfies Vite's 20.19+/22.12+ requirement. Match React types and test browser build. [React versions](https://react.dev/versions), [Vite 8 announcement](https://vite.dev/blog/announcing-vite8.html), [Vite guide](https://vite.dev/guide/). |
| Prisma / PostgreSQL driver | Prisma CLI/client/adapter-pg 7.x on the same exact release; compatible `pg` peer | Prisma 8 is RC; 7 remains supported. Use ESM, explicit generated client output, Prisma config and mandatory driver adapter; test actual setup against v7 docs. [Prisma 7](https://www.prisma.io/docs/orm/v7). |
| PostgreSQL / pgvector | PostgreSQL 17.x current maintenance patch; pgvector 1.0.0 | PostgreSQL 17 is supported through 2029-11-08; pgvector currently documents 1.0.0 with PostgreSQL 15+ support, so 17 is in range. Build/pin compatible extension image and test Prisma migrations plus raw queries. [PostgreSQL policy](https://www.postgresql.org/support/versioning/), [pgvector installation](https://github.com/pgvector/pgvector#installation), [Prisma supported DBs](https://www.prisma.io/docs/orm/v7/core-concepts/supported-databases). |
| Vector / full-text Prisma integration | Versioned custom SQL migrations and parameterized Node repositories | Native DB types/indexes/RLS need SQL beyond ordinary generated CRUD. Represent unsupported columns where needed, cast query outputs to supported types, and use tagged parameterized raw queries. Keep SQL in reviewed migrations/repositories. [Prisma PostgreSQL extensions](https://www.prisma.io/docs/postgres/database/postgres-extensions). |
| BullMQ / Redis | BullMQ 6.x Redis backend; Redis Open Source 8.2.x current patched release; compatible ioredis peer | BullMQ 6 has breaking backend API changes; use v6 APIs and Redis despite optional other backends. Documented Redis floor is 6.2+. AOF, noeviction and worker reconnect policy required. [BullMQ changelog](https://docs.bullmq.io/changelog), [datastores](https://docs.bullmq.io/), [connections](https://docs.bullmq.io/guide/connections), [Redis 8.2 notes](https://redis.io/docs/latest/operate/oss_and_stack/stack-with-enterprise/release-notes/redisce/redisos-8.2-release-notes/). |
| Python | CPython 3.12.x security-patched Linux container | Stable overlap with parser libraries; maintained through October 2028. Security-phase Linux image/source patch availability must be checked when pinning. [Python downloads/support table](https://www.python.org/downloads/). |
| Private Python API | FastAPI 0.168.x, Pydantic 2.x (at least 2.9), compatible Uvicorn/Starlette resolved by FastAPI dependencies | Official release notes list 0.168.0; Pydantic v2 baseline. Pin the complete resolver output and contract-test Python 3.12; do not independently force incompatible Starlette versions. [FastAPI releases](https://fastapi.tiangolo.com/release-notes/), [version guidance](https://fastapi.tiangolo.com/deployment/versions/). |
| pandas / XLSX / XLS / CSV | pandas 3.1.2, openpyxl 3.1.5+, xlrd 2.0.2+ on 2.x; Python `csv` and chunked pandas CSV parsing | pandas requires Python >=3.11 and NumPy >=2.0.2, and lists these Excel-reader floors. Explicit `engine='openpyxl'`/`'xlrd'`; pandas notes xlrd deprecation, so isolate it for future calamine evaluation. Avoid all-sheets DataFrames. [pandas package metadata](https://pypi.org/project/pandas/), [dependencies](https://pandas.pydata.org/docs/getting_started/install.html), [read_excel](https://pandas.pydata.org/docs/reference/api/pandas.read_excel.html), [xlrd scope](https://xlrd.readthedocs.io/en/stable/). |
| PDF | pdfplumber 0.11.11 and pypdfium2 5.15.2 | pdfplumber documents Python 3.12 testing and native text/table regions; pypdfium2 renders for OCR. Verify transitive pdfminer/PDFium/native wheels in Linux image; prohibit concurrent PDFium threads. [pdfplumber metadata](https://pypi.org/project/pdfplumber/), [pypdfium2 metadata](https://pypi.org/project/pypdfium2/), [API safety](https://pypdfium2.readthedocs.io/en/stable/python_api.html). |
| Image / OCR | Pillow 13.x, Tesseract 5.x with pinned language data | Pillow 13 supports Python 3.12. Pillow transforms plus Tesseract preprocessing suffice initially; evaluate OpenCV only if needed. Pin native library/build versions and languages. [Pillow support](https://pillow.readthedocs.io/en/stable/installation/python-support.html), [Tesseract distribution](https://tesseract-ocr.github.io/tessdoc/Downloads.html), [quality guidance](https://tesseract-ocr.github.io/tessdoc/ImproveQuality.html). |
| Storage / Compose | MinIO Community from an immutable reviewed source commit, S3 SDK v3 for Node; Docker Compose v2 | MinIO Community is source-only and legacy binaries are unmaintained; M1 must build a source-pinned image and record digest/toolchain. No maintained official binary tag is asserted here. Verify SDK peer/engine metadata and S3 multipart/versioning/checksum behavior in smoke tests. [MinIO source distribution](https://github.com/minio/minio#source-only-distribution), [AWS SDK v3 setup](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-up.html), [Compose readiness](https://docs.docker.com/compose/how-tos/startup-order/). |
| LLM / embeddings | Provider-neutral adapter; no provider/model selected | Choose provider only after residency, supported schema/embedding dimensions, rate limits and corpus evaluation. No universal API compatibility or quality claim. |

Additional implementation dependencies (Decimal library, session/OIDC client, scanner, test runners and telemetry SDKs) are not yet selected; M1 verifies their official engine/peer/platform constraints before pinning. This avoids implying that research alone proves a runnable installation.

## Necessary adaptations and tradeoffs

1. No required stack is substituted. PostgreSQL 17 and Node 24 are intentional supported compatibility baselines; latest major versions provide no demonstrated project benefit yet. Prisma 8 RC is excluded from this baseline.
2. Prisma remains the migration/persistence tool, with custom SQL for pgvector/full-text/RLS and append-only constraints. This is necessary to express PostgreSQL features outside generated ORM CRUD; it is not a separate Python persistence layer.
3. MinIO requires a reproducible local source build instead of assuming a maintained downloadable image. MinIO's AGPL and Redis 8's available licensing options must be recorded in the dependency/license inventory before distributing a deployment ([MinIO repository](https://github.com/minio/minio), [Redis licenses](https://redis.io/legal/licenses/)). No unsupported legal conclusion is implied.
4. xlrd supplies deliberate legacy XLS support, isolated behind a parser adapter because pandas now deprecates it. Workbook cached results are not trusted recalculation. An alternative XLS engine requires evidence/precision/resource evaluation first.
5. Native parsing and OCR are failure-prone on untrusted data. A resource-limited process can yield partial/failure even for structurally valid files; disclose coverage instead of promising universal parsing.
6. Semantic search query embedding also runs asynchronously to preserve the public-handler boundary. Cache hits can return immediately; misses require polling.
7. Documentation compatibility is verified here; actual dependency resolution, Docker build, provider tests, benchmark execution and security recovery verification remain explicit implementation gates.
