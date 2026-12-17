# Evidence-based acceptance review

**17 December 2026 evidence-ID addendum:** a corrupt source UUID in a supplier
citation caused the reported `INVALID_EVIDENCE`. The new input-bound v3 schema
constrains citation/anchor identifiers without weakening source validation or
repairing IDs heuristically. A fresh live worker run succeeded in 17.857 seconds,
persisting one invoice/line and 34 evidence rows; the supplier's correct header
location and both exact input/schema hashes were verified. The original failure
is preserved. All 265 automated tests passed, with two optional provider tests
skipped. [Evidence and remaining limits](invalid-evidence-fix.md) do not close the
broader acceptance gaps below.

**17 December 2026 decimal regression addendum:** a new versioned extraction run
on the reported document succeeded with one invoice and one line item in 17.405
seconds. A percentage-only discount retains raw evidence and a null monetary value.
The new provider contract, calendar-date parsing, explicit empty-output abstention
and source-word handling have focused regression coverage. All 261 automated tests
passed; two opt-in provider tests were skipped, separate from this actual live worker
run. [Evidence, intermediate failures and limits](invalid-decimal-fix.md) do not
establish representative accuracy or close the broader acceptance gaps below.

**16 December 2026 optimization addendum:** versioned larger chunks and bounded
overlap reduce the observed PDF's planned calls from 1,012 to 89. A real rerun
completed 25/25 units in 164.371 seconds, compared with an earlier 503.678-second
partial run stopped by its cap. All optimized responses for that PDF were
classified unsupported for invoice extraction, with no invoices emitted; this
does not verify financial content quality. Separately, a small synthetic live
comparison recovered 24/24 labelled header values/states and 4/4 line items in
the optimized profile. [Detailed evidence](extraction-optimization.md) preserves
baseline failures, different completion denominators and sampling limitations.
At the user's explicit request, invoice application spending caps are disabled;
accounting continues. The overall acceptance decision remains unchanged.

**16 December 2026 OpenAI addendum:** the configured provider has subsequently
switched to OpenAI `gpt-6-luna`, with operator-approved application limits of
$0.10 per run and $1.00 per organization per UTC day. The live adapter check
(`test-results/live/provider.json`) and actual queued synthetic PDF pipeline
(`test-results/openai/2026-12-16T16-22-15-071Z/results.json`) passed.
This is small-fixture integration evidence; representative model accuracy,
large-document model capacity, real account consent and billed costs remain
unverified. Historical Groq results below remain historical evidence.

**16 December 2026 provider addendum:** Groq `openai/gpt-oss-20b` has now been
exercised live using the operator-confirmed Free Plan. A synthetic adapter test
passed schema/evidence validation (`test-results/live/groq.json`). A real synthetic
PDF upload traversed MinIO, Python extraction, durable outbox/BullMQ and live Groq
to persist one invoice and six evidence records in one provider call:
`test-results/groq/2026-12-16T15-31-35-133Z/results.json`. Repeated extraction start
returned the same job. Authentication in that harness uses controlled Google
signature fixtures, not real Google consent. This supersedes the historical
"no live provider execution" blocker only. Representative extraction accuracy,
large-document LLM quality, embedding quality and provider billing remain unverified;
the overall acceptance decision below is unchanged.

Review date: **14 December 2026 (Asia/Dhaka)**. Scope: the original assignment,
all criteria R01–R24 in [requirements.md](requirements.md), and the seventeen
explicit verification topics. **The complete system is not accepted as finished.**
There is substantial working application code and real infrastructure execution,
but core live-model behavior, grouping review, accounting-convention review,
malware admission and representative quality/capacity gates remain incomplete.

`Implemented` means the described application behavior was inspected and exercised;
it does not imply production readiness or extraction accuracy. `Partial` means
some acceptance clauses are working while others are absent/unverified. `Missing`
and `unverified` identify specific subcriteria below. Historical stage reports are
not treated as fresh execution. Fake providers and seeded observations are named
explicitly and never counted as model-quality evidence.

The current decision is **9 implemented and 15 partial requirements**. Missing and unverified subcriteria are named explicitly; none is silently waived.

## Execution evidence

| ID  | Fresh execution / retained evidence                                                                                                        | What it establishes and excludes                                                                                                                                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E01 | `.cache/acceptance/node-check.log`, final release check logs; `npm run check`                                                              | 178 Vitest/Supertest/component tests passed, one live-provider test skipped; TypeScript, lint/format and Vite builds. Unit/provider transport substitutions are not live model calls.                                                                                                                                                                                                  |
| E02 | `.cache/acceptance/python-check.log`                                                                                                       | Ruff/mypy passed; 44 pytest tests passed, one host OCR test skipped because Windows lacks Tesseract. Actual OCR execution is established separately in E03/E05.                                                                                                                                                                                                                        |
| E03 | `test-results/system/2026-12-14T12-27-53-114Z/results.json` and sibling logs                                                               | Fresh baseline: 13 service/test stages passed, zero failed; static tests separately run; five intentional skips include unavailable live/representative/held-out checks. Actual PDF/images/workbooks/CSV, OCR, database, storage, BullMQ, SIGKILL, outages and nine browser workflows ran. This preceded the final source-index/coverage fixes; affected checks were rerun separately. |
| E04 | `scripts/api-acceptance.ts`, `.cache/acceptance/` final API/browser logs                                                                   | Real Supertest/application/database/queue assertions for source and current-field search, filters, correction conflicts, reconciliation, indexing and organization isolation; final results are recorded below. Semantic vectors in this suite are generated by the labelled fake provider.                                                                                            |
| E05 | `test-results/coverage/2026-12-14T13-02-05-978Z/results.json`                                                                              | Actual Tesseract executable hidden via processor PATH: document became partial, digital artifact survived, failed units retried after restoration, actual OCR completed, successful units were not repeated, and old artifacts remained history while previews selected current outputs.                                                                                               |
| E06 | `test-results/acceptance/large-pdf/20261214182856/report.json`, `run.json`, `capture-note.json`; `.cache/acceptance/large-pdf-current.log` | Fresh isolated-network, resource-capped **adapter-only** synthetic 1,000-page digital execution: 1,000 succeeded, zero failed; 1,611.71 s (26m 51.7s); maximum sampled per-unit child-tree RSS 76,062,720 bytes (72.54 MiB). Excludes API, queue, S3, LLM and whole-container peak; other host acceptance workloads ran concurrently.                                                  |
| E07 | `test-results/evaluation/2026-12-14T12-44-59-934Z-b4c71d38/results.json`, `report.md`                                                      | Fresh development-only synthetic evaluation: 13 attempted documents, 11 normalization successes and two expected rejections; no invoice-model predictions. Denominators and non-measured extraction fields are explicit.                                                                                                                                                               |
| E08 | `test-results/acceptance/stack.json`; `scripts/acceptance-stack.ts`                                                                        | Direct SQL checks PostgreSQL/pgvector and cosine calculation, actual Redis PING/INFO, private Python runtime/import versions and absence of DB/provider credentials, actual API/worker/frontend-proxy readiness.                                                                                                                                                                       |
| E09 | `scripts/demo.ts`; `test-results/demo/2026-12-14T13-10-28-879Z/results.json`                                                               | Reproducible real-service demonstration with explicit fake/controlled categories; durable IDs and source evidence retained without tokens. It is not an AI extraction or semantic-quality evaluation.                                                                                                                                                                                  |

Final affected checks passed: `.cache/acceptance/api-handoff-final.log` records the
real API suite; `test-results/acceptance/browser-handoff-final.json` records all
nine browser cases passing (210.3 s). After strengthening transaction serialization,
`test-results/index-handoff/2026-12-14T13-47-42-516Z/results.json` proves an actual
uncommitted refresh blocks completion, creates one durable follow-up and reaches
the current revision. `test-results/acceptance/browser-search-locked.json` records
the affected browser search case passing again on the final image. Final TypeScript,
lint and formatting checks passed; `.cache/acceptance/unit-handoff-authorized.log`
records 178 passed and one live test skipped. A preceding sandboxed Supertest run
failed with loopback `EACCES`; the authorized local-socket rerun passed.

Fresh operational evidence is
`test-results/operations/2026-12-14T13-44-39-536Z/report.json` (seven groups passed):
tenant isolation, tombstones/all-version deletion, dependency recovery, worker and
Express draining, Redis outage/outbox survival, and opt-in scoped retention.
`test-results/operations/fresh-migrations.json` records all **13** migrations applied
to an isolated empty database, with pgvector and operational RLS verified.

The fresh encrypted backup and isolated restore also passed:
`test-results/acceptance/backup.json` records **3,228 referenced object versions**
with **3,228 verified hashes** and matching relational table counts. Backup took
31.67 s and isolated restore/verification 28.65 s on this local dataset. The source
stack was preserved and restored ready; E08 was recaptured afterward. The drill
used the standard `ops:backup-drill` implementation with a separate report path to
preserve historical evidence. These timings are not production RPO/RTO or PITR proof.

The E06 benchmark finished and its actual stdout summary was retained. Its original
container used tmpfs, so per-page JSONL disappeared at container exit before copy.
That artifact-capture limitation is recorded rather than hidden. The reproduction
command uses a persistent report bind mount. The first attempt also found a removed
old image ID and did not execute any pages; it is not included in measured results.

## Stack verification

| Component                      | Status                                   | Implementation and execution                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| React/Vite/TypeScript          | Implemented, interface partial overall   | React 19.3.1 / Vite 8.4.2 manifests, `apps/web/src/app.tsx`, routed pages/session/client. Production nginx serves real API-backed screens; nine browser workflows run. No complete split/merge or accounting-convention editor.                                                                                                                                                                        |
| Express/TypeScript             | Implemented                              | Express 5.3.0, `apps/api/src/app.ts`, focused routes/controllers/middleware and shared services/repositories; versioned `/api/v1`, runtime contracts and real Supertest/browser requests.                                                                                                                                                                                                              |
| Node workers / Redis / BullMQ  | Implemented                              | `apps/worker/src`, transactional outbox, leases, attempts, bounded scheduling and API-work/invoice/reconciliation consumers; real duplicate delivery, SIGKILL and outage recovery.                                                                                                                                                                                                                     |
| Python processing              | Implemented, some criteria partial       | Private FastAPI service and bounded sandbox subprocesses; pdfplumber/PDFium, real Tesseract, Pillow, openpyxl/pandas, xlrd and CSV tools actually execute. Python neither consumes BullMQ nor writes PostgreSQL.                                                                                                                                                                                       |
| PostgreSQL / pgvector / Prisma | Implemented                              | PostgreSQL 17 image, vector extension and real cosine SQL, FTS/index tables, tenant RLS and versioned migrations. Prisma vector access remains parameterized SQL/unsupported type integration.                                                                                                                                                                                                         |
| MinIO/S3                       | Implemented locally                      | Streamed versioned objects, hashes, authorized immutable references and short access capabilities; original/evidence fetches, recovery and retention use actual objects. Managed/distributed storage deployment is unverified.                                                                                                                                                                         |
| Configurable live LLM API      | **Unverified live; adapter implemented** | `invoice/provider.ts` implements fixed-origin OpenAI Responses API, strict JSON Schema, no tools, refusal/truncation/error handling and usage. Node workers orchestrate calls/budgets. Tests replace transport or use `FAKE-labelled-fixtures-v1`; **no real API credentials are configured**, and the user requested blocked reporting. It cannot be accepted as a verified working live integration. |
| Semantic embeddings            | **Partial / live unverified**            | Actual pgvector filtering/cosine and hybrid ranking work with fake bag-of-words vectors. Real embedding adapter/configuration/budgets exist, but no live provider or semantic relevance evaluation ran.                                                                                                                                                                                                |

Official [OpenAI structured-output guidance](https://developers.openai.com/api/docs/guides/structured-outputs)
was checked against the adapter's request/error handling. Schema constraints do not
establish factual correctness or eliminate refusal/incomplete responses. No new
provider/model version was selected. Runtime/provider failures and business evidence
must still be validated. See [dependency review](dependency-review.md) for license
and native/image review gaps.

## Requirement-by-requirement assessment

The explicit topic numbers in the second column refer to the seventeen topics in
the acceptance request. Short file names refer to the full linked repository paths
in the traceability table; tests execute the listed services except where their
fixture/provider substitution is stated.

| Requirement / status                                     | Explicit topics | Files, endpoints and screens                                                                                                                            | Automated coverage                                                                                                  | Actual execution                                                                                                                 | Limitations / remaining acceptance work                                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R01 Implemented** — multiple uploads                   | 1               | `services/uploads.ts`, `file-signatures.ts`, storage adapter; `POST /upload-batches`, `PUT /documents/:id/content`; `/upload`, `/batches/:id`           | `ingestion.test.ts`, processing and browser upload suites                                                           | E02/E03: all seven formats, independent corrupt siblings, streaming/hash/idempotent manifest and immutable objects               | Malware gating is separate R21; supported resource limits can reject otherwise valid large files.                                                                                                                                                                                             |
| **R02 Partial** — digital/scanned/mixed PDF              | 2               | `pdf_adapter.py`, `ocr.py`, private `/internal/v2/units`; document preview                                                                              | `test_adapters.py`, `test_ocr_execution.py`, adapter acceptance; E05 coverage regression                            | E03: real digital words, scanned/mixed OCR, rotation and suppression; E05 retains digital text when OCR fails                    | Fusion/provenance work, but separately persisted full native and OCR layer artifacts are not both retained: masking/suppression discards overlapping OCR words. Broad OCR quality remains unverified.                                                                                         |
| **R03 Implemented** — images/TIFF                        | 1, 2, 3         | `ocr.py`, image adapter, IR transforms; original/page preview                                                                                           | Adapter/native fixtures for JPG/PNG/TIFF, rotation, skew, poor/blank/damaged images                                 | E02/E03 exercise real files and two-frame TIFF; actual OCR in Linux                                                              | Decoder recovery is limited by the codec; malformed frame headers can prevent discovery. Handwriting/other languages and representative poor scans are unverified.                                                                                                                            |
| **R04 Partial** — spreadsheets/CSV                       | 1, 3            | `spreadsheet_adapter.py`, parsers, IR; `/documents/:id/sheets`, `/previews/:id`; sheet/table UI                                                         | XLSX/XLS/CSV, hidden metadata, merged cells, encodings, formulas, cached/missing values, reordered/repeated headers | E02/E03 and real mapped reconciliation exercise all readers and multiple sheets                                                  | Hidden-sheet inclusion has no configurable public control; global XLS structures are resource-limited; formulas are preserved, not executed/recalculated.                                                                                                                                     |
| **R05 Implemented** — explicit input/processing failures | 1, 12           | Signature/ZIP/parser policy, worker verification, pipeline; jobs/units/errors/previews                                                                  | Corrupt/password/macro/external-link/size/time tests; coverage recovery                                             | E03 independent failures; E05 actual OCR dependency loss gives partial status, explicit unit failure and retained evidence       | Some damaged containers cannot expose individual recoverable units; error explanations are intentionally content-free.                                                                                                                                                                        |
| **R06 Partial** — invoice headers/items                  | 6               | `contracts/src/invoice.ts`, `invoice/input.ts`, provider/validation and extraction service; `/documents/:id/invoice-extractions`, invoice detail/lines  | `invoice-extraction.test.ts`, worker tests, fake-labelled CSV integration                                           | E03/E09 prove schemas, worker persistence and grounded fixture observations; required fields and decimal strings are represented | **No live PDF/image invoice extraction verified.** Default fake provider recognizes labelled rows and only scripts limited line content. Full tax components, document discounts/charges, net/gross fields and typed credit-note extraction are not fully in the output contract.             |
| **R07 Partial** — no invention / uncertainty             | 7               | Null/raw/normalized/candidate schemas, grounding validator and prompt files; unavailable/conflict UI                                                    | Missing, ambiguous currency/date, invalid JSON, refusal, fabricated normalization/evidence and injection cases      | E01/E03 enforce deterministic rejection/null behavior                                                                            | No measured live hallucination/missing-value accuracy. Conflicting candidates are preserved but unavailable-reason enum uses ambiguity rather than an explicit `conflicting` value. Grounding cannot prove all model facts true.                                                              |
| **R08 Partial** — multiple/spanning invoices             | 5               | Bounded atoms/chunk overlap and `groupFragments`; invoice selector                                                                                      | Grouping/continuation/distinct equal rows/missing-page tests; labelled multi-invoice worker test                    | E01/E03 exercise deterministic grouping; source multi-page PDF actually processes                                                | Live boundary detection unverified. **Manual split/merge/grouping-revision API and UI are missing**; corrections copy existing grouping. Long invoice grouping across a 1,000-page live model run is unverified.                                                                              |
| **R09 Implemented** — field/source evidence              | 2, 6, 7         | IR source references/coordinates/cells, field evidence, grounding checks; `/extraction-versions/:id/evidence`, preview and source links                 | Quotes/locators/rotated mappings and real source-navigation browser tests                                           | E03/E05/E09: immutable original/artifact references, digital coordinates, actual OCR/cells and correction evidence               | Populated financial fixtures are controlled/fake where stated. Evidence validity tests are not representative extraction/evidence quality measurements.                                                                                                                                       |
| **R10 Partial** — financial arithmetic                   | 8               | Decimal.js policy/financial engine, from-extraction adapter, shared assessment service; findings/review screens                                         | Rounding, inclusive/exclusive tax, discounts, credits, charges, invalid/missing operands                            | E01/E03: real engine and persisted findings; E07 six labelled FIN.TOTAL cases                                                    | Engine supports evidence-backed conventions, but automatic extraction leaves them unknown and **there is no public API/UI for submitting reviewed calculation conventions**. Many arithmetic findings correctly remain `insufficient_evidence`; broad financial verification is not complete. |
| **R11 Implemented** — duplicate candidates               | 8               | `validation/duplicates.ts`, scoped duplicate repository and assessment; findings UI                                                                     | Same bytes versus business identity, exact/fuzzy/missing number/foreign tenant                                      | E03 actual hashes and persisted controlled identity candidates; E07 four labelled duplicate-pair cases                           | Supplier-name matching is not legal identity proof; fuzzy candidates require review; no automatic merge/delete or measured business-corpus precision.                                                                                                                                         |
| **R12 Implemented** — reconciliation module              | 9, 10           | Reconciliation repositories/engine/service, versioned profiles/mappings; comparison APIs and `/reconciliations`                                         | PDF/PDF and PDF/XLSX/XLS/CSV, reordered rows, ambiguity/duplicates, currency/FX/aggregation/line differences        | E03 real parsing/queues/results; E09 PDF/PDF mismatch/correction and sheet-2 XLSX comparison                                     | PDF financial observations in these tests are controlled fixtures; the comparison module is verified independently of the unverified upstream live extraction. Human ambiguity dispositions do not turn fuzzy similarity into equality.                                                       |
| **R13 Partial** — status/reprocessing                    | 11, 12          | Pipeline, outbox/cleanup, leases/attempts/current-artifact pointers; job/progress/retry/reprocess APIs and screens                                      | Duplicate delivery, SIGKILL/WORKER_LOST, backoff, failed-only retry, full versions, partial pages, cancellation     | E03 real interruptions/outages and bounded 1,000-page discovery/cancellation; E05 partial OCR recovery retains earlier artifacts | Retry wait is encoded as queued plus availableAt; skipped is not a distinct UI/status count. Native OCR misconfiguration requires restoration before retry; old artifacts remain history.                                                                                                     |
| **R14 Partial** — corrections/review                     | 13              | Corrections/review services and audited revisions; `If-Match`, `/invoices/:id/corrections`, versions/reviews; editable headers/lines/history            | Optimistic conflicts, reason/evidence, old/new snapshots, validation/search refresh and stale comparison tests      | E03/E09 real API and browser corrections preserve original version and rerun assessment                                          | Header/line value workflows work; **grouping edits and split/merge revisions are absent**. Advanced convention review is also absent (R10).                                                                                                                                                   |
| **R15 Implemented** — keyword retrieval                  | 14              | Parameterized FTS repository/search service, current generation/version guards; `/search`, `/documents/:id/reindex`; search/evidence UI                 | Runtime filters, exact identifier, isolation, cursor, corrections, source-text regression                           | E03 baseline plus E04 affected rerun after fixing source omission                                                                | Existing documents need explicit reindex to acquire the new source projection. Original-source hits carry no current invoice/amount values; financial filters apply to invoice-linked chunks. Search quality/100,000-chunk latency is unverified.                                             |
| **R16 Partial** — semantic/hybrid                        | 14              | Embedding adapter/ledger, pgvector exact cosine and rank fusion; search modes                                                                           | Fake provider vectors, dimensions/version mismatch, degraded keyword behavior, stale index, budget tests            | E03/E04/E09 use actual PostgreSQL vectors/ranking with **FAKE** embeddings                                                       | **Live semantic integration/relevance unverified**, as requested. No representative recall/MRR/nDCG evaluation or large filtered-vector capacity measurement. Cross-replica embedding admission/rate limiting remains a deployment gap.                                                       |
| **R17 Partial** — React workflows                        | 15              | React routing/query/forms/session, uploads/library/document/review/search/comparison/activity pages, bounded PDF canvas/table windows                   | Nine real Playwright flows plus four RTL tests; responsive/error/permissions/history/evidence                       | E03 and affected final browser rerun; frontend reaches real Express                                                              | Missing split/merge and convention editor; no exhaustive keyboard/screen-reader/accessibility audit or 1,000-page browser resource measurement.                                                                                                                                               |
| **R18 Partial** — REST/auth/org scope                    | 16              | JWT/OIDC membership/RBAC, runtime contracts, middleware/repositories/RLS, OpenAPI; all public screens                                                   | Supertest, real API/processing/correction/search/reconciliation/operations isolation; 401/403/404                   | E01/E03/E04/E08; authorized short-lived file access and viewer denial exercised                                                  | Broad controls are verified; **every endpoint × all roles × two organizations has not been exhaustively enumerated**. Production OIDC/PKCE provisioning and admin membership/provider-policy management are not delivered as complete workflows.                                              |
| **R19 Implemented** — durable/private boundaries         | 11              | BullMQ dispatcher/Node consumers, private Python supervisor and signed fixed-origin storage references                                                  | Duplicate delivery, expired leases, lost worker, Redis/processor outages, URL/tenant/body-bound authorization       | E02/E03/E05/E08 show actual queue→Node→Python→S3→Node DB path; Python has no DB/provider credentials                             | Current private contract is **v2**, an intentional versioned successor to the planning document's v1. At-least-once provider charges can remain uncertain after a lost reply; reservations are conservative.                                                                                  |
| **R20 Partial** — large bounds/fairness                  | 4, 17           | Bounded pages/frames/chunks, global permits, per-job windows, sandbox limits, standalone/full-stack benchmark runners                                   | Bounds, resource/permit policy, partial/cancel/recovery and benchmark-metric unit tests                             | E06 fresh 1,000-page digital adapter completion; E03 1,000-page unit discovery/cancel and explicit 1,001 rejection               | **No fresh full-stack 1,000-page scanned/mixed run**, no all-service exact peak/scratch proof, no per-tenant quota/fairness proof, no 100,000-chunk/10-reader target trial. Earlier full-stack digital measurements are historical and are not a fresh acceptance rerun.                      |
| **R21 Partial** — untrusted input                        | 16              | Type/ZIP/pixel/CPU/memory/deadline controls, native sandbox, no Python egress, strict extraction/no tools, safe React/attachments/log redaction         | Parser/security/injection/unsafe-text/authenticated-source tests and native sandbox probes                          | E02/E03/E05 exercise limits, no source markup execution and denied access                                                        | **Malware scanner/verdict-driven quarantine and export/formula-injection policy are missing**; there is no CSV export feature. Kernel/network/TLS/secret-manager operations and native/OCI/Go scans remain deployment work.                                                                   |
| **R22 Implemented** — reproducible foundation            | Stack           | Workspaces, manifests/lockfiles/config, Dockerfiles/Compose, Prisma SQL/RLS/vector migrations, CI and setup guides                                      | Builds, startup/readiness, populated migration upgrade, isolated empty-database migrations                          | E01/E03/E08 and isolated migration rerun; no repository/volume reset                                                             | This repository has no Git metadata; changes are in the workspace. Local topology is not a production HA/TLS deployment; license/native/image review remains open.                                                                                                                            |
| **R23 Partial** — evaluation                             | 17              | Dataset/prediction contracts, frozen synthetic split checks, metrics/scoring/capture/rules and benchmark runners                                        | Metric denominators, split leakage, failure/null accounting, real normalization/OCR                                 | E07 reports actual small synthetic OCR/rules/latencies/resources; E06 large digital adapter timing                               | **No independently annotated representative corpus, live header/line/boundary/hallucination measurements, search relevance scorer or agreed business quality thresholds.** Held-out model evaluation and provider billed cost are unverified.                                                 |
| **R24 Partial** — operations/recovery                    | 11, 17          | Redacted correlation logs, tenant operations/private queue metrics, retention/all-version purge, graceful shutdown, encrypted snapshot/isolated restore | Operational outage/drain/deletion tests and restore/migration scripts                                               | Fresh behavior/regressions plus explicitly referenced operational/restore evidence; readiness actually checked                   | Local integrity/drain drills do not establish production RPO/RTO, managed/distributed/PITR restore, independent deletion-journal replay, external alerts, legal holds or off-host key escrow.                                                                                                 |

## Contract/default deviations from the planning baseline

The original proposed numbers remain engineering targets. Current defaults are
stricter for several resources: 512 MiB decompression rather than the proposed
1 GiB, 500 spreadsheet rows per unit rather than 5,000, four scheduled units rather
than eight, and 30-second unit timeouts rather than 180 seconds. They are snapshotted
and validated, not measurements of maximum capacity. LLM requests are bounded by
24,000 input bytes with conservative spending reservations and 4,000 output tokens;
this is not the originally proposed 8,000/2,000-token profile. Configure and retest
the desired profile before release. Private contracts advanced from planned v1 to
v2; financial abstention is named `insufficient_evidence` rather than the planning
document's `not_evaluable`. These changes do not close unmeasured performance gates.

## Actual evaluation and capacity interpretation

E07 attempted all **13** development documents: **11 succeeded and two failed as
expected** (corrupt/encrypted). These rates describe normalization, not invoice
accuracy. Queue p50/p95 was 1,016/2,189 ms; processing p50/p95 6,457/22,109 ms;
end-to-end p50/p95 7,741/24,625 ms. OCR edit counts were 0/684 characters and
0/96 words on supplied synthetic transcripts. Six declared validation cases and
four reconciliation cases are narrow deterministic diagnostics, not estimates of
production correctness. No header/line/boundary/missing-value/hallucination score
was measured because there were no model predictions.

E06 used two CPU-limited adapter workers in a 2 GiB container on synthetic digital
pages with OCR disabled. Per-unit RSS sampling was every 50 ms and can miss transient
peaks; it excludes parent/cache/container total. The reference host and software are
recorded in E08 and E06 run metadata. The run overlapped other acceptance work,
so it is not an isolated-host capacity comparison. Do not infer documents/day,
full OCR/LLM capacity or real extraction accuracy from it.

## Defects corrected during this review

1. Original source text stopped being indexed once invoice versions existed.
   Source and effective-financial chunks are now both indexed, with distinct source
   labels and no financial values attached to original-only hits. Existing indexes
   require explicit refresh; an API regression tests source-only terms.
2. Mixed-page OCR failures could be labelled full success. Node now persists
   `OCR_INCOMPLETE`, retains useful digital artifacts, aggregates partial status,
   and allows missing units to be retried after the actual dependency is restored.
3. The original artifact-per-unit uniqueness prevented retaining a partial artifact
   and writing its retried result. Forward migration
   `202612140004_artifact_attempt_history` keys uniqueness by generated attempt
   destination as well; current previews/search/extraction select the unit's current
   artifact pointer, preserving older immutable outputs as history.
4. Known Prisma persistence failures are no longer mislabeled processor outages.
   Their safe code is `PERSISTENCE_FAILED`; existing durable retry/fencing remains.
5. Unit list responses returned internal unit fields through a broad Prisma include.
   They now use an explicit DTO selection omitting lease tokens and output keys;
   the real API regression asserts their absence.
6. A browser rerun exposed a refresh race: the worker could retire an old index job
   after a newer revision coalesced into it, leaving the index queued indefinitely.
   Fenced completion now schedules a durable follow-up when its revision is stale.
   `scripts/index-handoff-acceptance.ts` passed against real jobs/outbox/storage,
   including duplicate completion and eventual worker recovery. Its controlled
   timing fixture and overlapping transaction are labelled in
   `test-results/index-handoff/2026-12-14T13-47-42-516Z/results.json`.
   The failed browser run is preserved in
   `test-results/acceptance/browser-before-handoff-fix/`. Previously stranded indexes
   require an explicit authorized reindex; the fix prevents future lost handoffs.

The first new migration attempt used an unquoted mixed-case index identifier and
rolled back. The previous index was verified intact before resolving the failed
attempt and applying the corrected, previously unapplied migration. No existing
document/history rows were reset or deleted. The first coverage-regression failure
exposed the artifact uniqueness issue; its log remains under `.cache/acceptance/`.

## Acceptance blockers and remaining work

- **Credentials/scope:** user requested that live LLM, real embeddings and billing
  checks remain blocked. Adapter and fake transport success do not close this gate.
- **Core functionality:** implement audited invoice split/merge/grouping revisions,
  reviewed accounting-convention API/UI, fuller invoice tax/adjustment/credit typing,
  hidden-sheet inclusion controls and malware quarantine/verdict policy.
- **Data/quality:** obtain permitted, independently adjudicated business documents,
  template-separated held-out sets and business thresholds; measure actual
  extraction/hallucination/grouping/evidence/search quality without leakage.
- **Resources/performance:** execute full scanned/mixed 1,000-page and full-stack
  capacity/fairness/large-search trials on declared resources; include accurate
  service peaks, scratch storage, concurrency and failure denominators.
- **Deployment:** provision/test production identity/TLS, external monitoring,
  secret/key rotation, license/native/OCI/Go review, legal holds and off-host/PITR
  disaster recovery. These are not established by local application controls.

The first demo run used an invalid search page size and timed out under the real request validator; it is retained as a failed run. The corrected script validates search requests before polling. Search API regression assertions were also updated to distinguish original-source chunks from current invoice chunks, including negative-only queries, rather than assume one hit per document.

Exact startup, testing, demonstration, evaluation and benchmark commands are in
[acceptance-commands.md](acceptance-commands.md). [Traceability](traceability.md)
contains the updated requirements-to-tests table. A future acceptance decision
must close the blockers with new evidence rather than relabel these partial rows.
