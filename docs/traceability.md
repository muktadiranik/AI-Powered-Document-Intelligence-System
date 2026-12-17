# Requirements, implementation and test traceability

PDF-to-Excel browser extension (17 December 2026):

| Requirements | Implementation | Tests and execution evidence |
| --- | --- | --- |
| R01/R07/R09/R12/R17: upload, live extraction, mapped workbook comparison and evidence | React upload/document/reconciliation screens, shared reconciliation services, real Python adapters and queued OpenAI provider | [Standalone real-service browser runner](../scripts/reconciliation-browser-acceptance.ts): PDF/XLSX/XLS uploads, sheet 2, reordered columns, matching and missing records, cell evidence; [scope and actual outcomes](reconciliation-browser-verification.md) |
| R14/R18/R19: audited revisions, stale recalculation and access control | Corrections, source bindings, immutable results, session membership and role middleware | Runner verifies two retained versions, correction reason, fresh findings, stale totals suppression, current-version bindings, viewer 403 and denied organization overrides |
| R12/R17: mismatched records must not imply verified totals | Reconciliation results explicitly render an empty verified-totals state | Focused regression in [component tests](../tests/components/reconciliation-setup.test.tsx) failed before the fix; synthetic CSV mismatch exercises the fixed screen against real persistence |

These focused checks use synthetic sources and controlled Google signatures in an
isolated API. They do not replace the broader original acceptance review or claim
live Google consent, representative accuracy or production-scale capacity.

Evidence-ID regression (17 December 2026): R07/R09 map to the v3 input-bound
source-ID schema in `packages/contracts/src/invoice.ts`, both provider adapters,
and the unchanged Node evidence validator. `tests/unit/invoice-extraction.test.ts`
covers repeated words with a mistyped ID, wrong quotes, scoped citation/anchor enums,
bounded/deduplicated enums, exact request schemas, call hashing and legacy compatibility;
`tests/unit/groq-provider.test.ts` checks the second provider's bound wire schema.
The real worker rerun persisted one invoice/line and 34 evidence rows, with the
correct supplier header location and both call hashes independently verified.
All 265 automated tests passed; two optional provider tests were skipped, separate
from this actual live run. [Execution evidence and limits](invalid-evidence-fix.md).

Decimal regression extension (17 December 2026):

| Requirements | Implementation | Tests and actual evidence |
| --- | --- | --- |
| R07 / R10: canonical decimals, no invented money, field evidence | `contracts/src/invoice.ts` decimal-v2 schema; `prompts/invoice/v2/system.txt`; invoice provider/validation/services | `tests/unit/invoice-extraction.test.ts`: percentage-only discounts, invalid decimals/candidates, explicit abstention, calendar dates and source typography; [live persisted result and limitations](invalid-decimal-fix.md) |
| R13: history and bounded reruns | saved policy selects prompt/schema hashes; rejected call observations retained; legacy checkpoints preserved | Failed and partial live histories retained; new run succeeded 1/1 units, one invoice/line, two provider calls; 261 automated tests passed, two opt-in live tests skipped |


Chunking/performance extension (16 December 2026):
[versioned bounded packing](../packages/business/src/invoice/input.ts),
[snapshotted worker policy](../apps/worker/src/invoice.ts),
[live quality/performance comparison](../benchmarks/extraction-optimization.ts),
[synthetic labels](../tests/fixtures/invoice-extraction/chunking-quality.json) and
[real PostgreSQL capped/unlimited checks](../scripts/invoice-policy-acceptance.ts).
See [actual measurements and limitations](extraction-optimization.md).
The optimized fixture profile recovered 24/24 labelled header values/states and
4/4 line items. A separate real PDF completed 25/25 units in 164.371 seconds but
was classified unsupported for invoice extraction (zero invoices). That runtime
result is not extraction-accuracy evidence. All 254 historical input hashes were
reproduced with legacy packing. Application caps can be explicitly disabled;
usage accounting and provider billing/quota constraints remain distinct.

OpenAI switch (16 December 2026): `gpt-6-luna` with explicit metered budgets and
optional versioned reasoning policy is handled by the existing OpenAI adapter.
[Setup helper](../scripts/openai-setup.mjs),
[provider tests](../tests/unit/invoice-extraction.test.ts),
[live evidence/schema test](../tests/live/provider.live.test.ts) and
[queued PDF check](../scripts/invoice-provider-acceptance.ts) cover the change.
Actual live pipeline passed:
`test-results/openai/2026-12-16T16-22-15-071Z/results.json`.
Default suite: 238 passed, two live tests skipped; live OpenAI checks ran separately.
This updates integration evidence without claiming representative extraction
accuracy, verified provider billing or live Google consent.

Extraction-start response regression (16 December 2026): the document UI and API
now share `publicJobSchema` for the durable acknowledgement, while progress keeps
its full detail schema. Coverage:
[React start/progress/refresh and malformed-receipt cases](../tests/components/invoice-extraction.test.tsx)
and [Supertest receipt/Location check](../tests/unit/public-api.test.ts).
Actual browser replay against real API/database/Redis and an existing synthetic
invoice passed, with zero new provider calls:
`test-results/extraction-response/results.json`. The reported user's earlier jobs
were accepted; partial/failed units included Groq rate-limit errors, a separate
provider-capacity condition. No failed or successful history was discarded.
The complete default suite passed with `npm test -- --maxWorkers=2`: 237 passed,
two opt-in live tests skipped. Type checks, ESLint, formatting, frontend production
build and restarted API/worker/web readiness also passed.

Groq provider extension (16 December 2026, R06/R07 remain partial for representative
quality): [adapter](../packages/business/src/invoice/groq.ts),
[worker](../apps/worker/src/invoice.ts),
[unit cases](../tests/unit/groq-provider.test.ts),
[live synthetic check](../tests/live/groq.live.test.ts) and
[queued live PDF acceptance](../scripts/groq-acceptance.ts).
Actual live pipeline evidence: `test-results/groq/2026-12-16T15-31-35-133Z/results.json`.
The operator confirmed the Groq Free Plan; provider billing was not independently
verified. These checks establish integration for small synthetic inputs, not
business extraction accuracy or 1,000-page LLM capacity.

## Current acceptance review — 14 December 2026

This table supersedes completion implications in historical stage maps below. See [acceptance-report.md](acceptance-report.md) for each criterion, endpoints/screens, actual evidence E01–E09 and remaining work; [acceptance-commands.md](acceptance-commands.md) reproduces the checks. The machine-readable decision is [acceptance-matrix.json](acceptance-matrix.json). Fake providers and controlled observations are never live-model quality evidence.

| Requirement | Status | Primary implementation | Automated checks | Execution / outstanding gate |
| --- | --- | --- | --- | --- |
| R01 | implemented | [packages/business/src/services/uploads.ts](../packages/business/src/services/uploads.ts) | [scripts/processing-acceptance.ts](../scripts/processing-acceptance.ts) | E02/E03: all seven formats and independent corrupt siblings |
| R02 | partial | [services/document-processor/src/document_processor/pdf_adapter.py](../services/document-processor/src/document_processor/pdf_adapter.py) | [scripts/adapter-acceptance.ts](../scripts/adapter-acceptance.ts) | E03/E05: real OCR and mixed dependency recovery; full raw layer retention incomplete |
| R03 | implemented | [services/document-processor/src/document_processor/ocr.py](../services/document-processor/src/document_processor/ocr.py) | [services/document-processor/tests/test_adapters.py](../services/document-processor/tests/test_adapters.py) | E02/E03: actual images, transformations and TIFF frames |
| R04 | partial | [services/document-processor/src/document_processor/spreadsheet_adapter.py](../services/document-processor/src/document_processor/spreadsheet_adapter.py) | [services/document-processor/tests/test_adapters.py](../services/document-processor/tests/test_adapters.py) | E02/E03: real XLSX/XLS/CSV and formulas; hidden-sheet controls missing |
| R05 | implemented | [packages/business/src/services/pipeline.ts](../packages/business/src/services/pipeline.ts) | [scripts/coverage-acceptance.ts](../scripts/coverage-acceptance.ts) | E03/E05: failure codes and retained partial evidence |
| R06 | partial | [packages/business/src/invoice/provider.ts](../packages/business/src/invoice/provider.ts) | [scripts/invoice-acceptance.ts](../scripts/invoice-acceptance.ts) | E01/E03/E09: FAKE/controlled fields; live provider blocked |
| R07 | partial | [packages/business/src/invoice/validation.ts](../packages/business/src/invoice/validation.ts) | [tests/unit/invoice-extraction.test.ts](../tests/unit/invoice-extraction.test.ts) | E01/E03: null/evidence/injection guards; real accuracy not measured |
| R08 | partial | [packages/business/src/invoice/input.ts](../packages/business/src/invoice/input.ts) | [tests/unit/invoice-extraction.test.ts](../tests/unit/invoice-extraction.test.ts) | E01/E03: deterministic boundaries; split/merge and live quality missing |
| R09 | implemented | [apps/web/src/pages/preview.tsx](../apps/web/src/pages/preview.tsx) | [tests/e2e/workspace.spec.ts](../tests/e2e/workspace.spec.ts) | E03/E05/E09: coordinates/cells and browser evidence |
| R10 | partial | [packages/business/src/validation/financial.ts](../packages/business/src/validation/financial.ts) | [tests/unit/financial-validation.test.ts](../tests/unit/financial-validation.test.ts) | E01/E03/E07: Decimal engine; public convention review missing |
| R11 | implemented | [packages/business/src/validation/duplicates.ts](../packages/business/src/validation/duplicates.ts) | [scripts/financial-acceptance.ts](../scripts/financial-acceptance.ts) | E03/E07: hashes and exact/fuzzy candidates |
| R12 | implemented | [packages/business/src/services/reconciliation.ts](../packages/business/src/services/reconciliation.ts) | [scripts/reconciliation-acceptance.ts](../scripts/reconciliation-acceptance.ts) | E03/E09: real comparison; PDF observations controlled |
| R13 | partial | [packages/business/src/services/pipeline.ts](../packages/business/src/services/pipeline.ts) | [scripts/processing-acceptance.ts](../scripts/processing-acceptance.ts) | E03/E05: SIGKILL/retry/partial artifacts; distinct skipped/retry-wait counts absent |
| R14 | partial | [packages/business/src/services/corrections.ts](../packages/business/src/services/corrections.ts) | [tests/e2e/workspace.spec.ts](../tests/e2e/workspace.spec.ts) | E03/E09: audited value/line edits; grouping workflow missing |
| R15 | implemented | [packages/business/src/services/search.ts](../packages/business/src/services/search.ts), [durable index handoff](../packages/business/src/services/api-work.ts) | [scripts/api-acceptance.ts](../scripts/api-acceptance.ts), [index handoff regression](../scripts/index-handoff-acceptance.ts) | E04: source/current-field index regression and stale-revision handoff; reindex old documents |
| R16 | partial | [packages/business/src/search/metered.ts](../packages/business/src/search/metered.ts) | [scripts/api-acceptance.ts](../scripts/api-acceptance.ts) | E03/E04/E09: actual pgvector, FAKE embeddings; live semantics blocked |
| R17 | partial | [apps/web/src/app.tsx](../apps/web/src/app.tsx) | [tests/e2e/workspace.spec.ts](../tests/e2e/workspace.spec.ts) | E03/final browser: nine workflows; split/merge/a11y completeness missing |
| R18 | partial | [packages/business/src/services/authentication.ts](../packages/business/src/services/authentication.ts) | [tests/unit/api.test.ts](../tests/unit/api.test.ts) | E01/E03/E04/E08: RBAC/org checks; exhaustive role/endpoint matrix and production IdP unverified |
| R19 | implemented | [apps/worker/src/processing.ts](../apps/worker/src/processing.ts) | [scripts/processing-acceptance.ts](../scripts/processing-acceptance.ts) | E02/E03/E05/E08: bounded private v2 calls and durable real queue |
| R20 | partial | [services/document-processor/src/document_processor/benchmark.py](../services/document-processor/src/document_processor/benchmark.py) | [benchmarks/run.ts](../benchmarks/run.ts) | E06: 1000 digital pages; full OCR/mixed/fairness targets unverified |
| R21 | partial | [services/document-processor/src/document_processor/sandbox.py](../services/document-processor/src/document_processor/sandbox.py) | [services/document-processor/tests/test_ingestion.py](../services/document-processor/tests/test_ingestion.py) | E02/E03/E05: actual limits/sandbox; malware quarantine/export policy missing |
| R22 | implemented | [compose.yaml](../compose.yaml) | [scripts/operations-migrations-acceptance.ts](../scripts/operations-migrations-acceptance.ts) | E01/E03/E08: builds/upgrade plus fresh 13-migration rerun |
| R23 | partial | [evaluation/metrics.ts](../evaluation/metrics.ts) | [evaluation/run.ts](../evaluation/run.ts) | E07: synthetic OCR/rules/timings; representative/live/held-out/search quality missing |
| R24 | partial | [packages/business/src/services/retention.ts](../packages/business/src/services/retention.ts) | [scripts/operations-acceptance.ts](../scripts/operations-acceptance.ts), [backup/restore drill](../scripts/operations/backup-drill.ts) | Fresh seven operational groups passed; isolated restore verified 3,228 object-version hashes; production PITR/RPO/RTO/alerts not verified |

## Historical stage maps

Google authentication extension (16 December 2026, R18 remains partial pending live
Google account/consent verification): [`/login`](../apps/web/src/pages/google-sign-in.tsx),
[Google routes](../apps/api/src/routes/google-authentication.ts),
[verifier](../packages/business/src/auth/google.ts),
[invitation binding](../prisma/migrations/202612160001_google_identity_binding/migration.sql).
Coverage: [cryptographic/API tests](../tests/unit/google-authentication.test.ts),
[React tests](../tests/components/google-sign-in.test.tsx), and
[real database/Redis plus controlled browser acceptance](../scripts/google-auth-acceptance.ts).
Provider keys/SDK in controlled tests are explicitly synthetic; they are not live
Google evidence. Google mode replaces the local form and disables local issuance.
Open registration now uses the versioned
[private-workspace function](../prisma/migrations/202612160002_google_self_registration/migration.sql)
and [membership repository](../packages/business/src/repositories/google-memberships.ts).
The same API/browser suite covers previously uninvited non-Gmail Google accounts,
concurrent registration, role preservation, tenant document isolation, revocation,
remembered-session restoration and logout. Real database/Redis execution passed:
`test-results/google-auth/2026-12-16T09-40-06-869Z/results.json` (controlled issuer/SDK).

Local-auth extension (15 December 2026, R18 remains partial):
[`/access-token` page](../apps/web/src/pages/access-token.tsx) and
[`/api/v1/auth/access-token` routes](../apps/api/src/routes/access-token.ts) add
code-protected local token generation. Coverage is in
[Supertest token boundaries](../tests/unit/local-access-token.test.ts),
[React behavior](../tests/components/access-token.test.tsx) and
[real browser login](../tests/e2e/access-token.spec.ts). Production/OIDC issuance
remains disabled; production identity onboarding is still outside this flow.


## Reproducible testing and evaluation

| Requirement | Implementation | Verification |
| --- | --- | --- |
| R23 honest measurements, denominators and labeled development/held-out sets | [dataset schema](../evaluation/schema.ts), [frozen labels](../evaluation/datasets/synthetic-v1.json), [leakage/checksum checks](../evaluation/dataset.ts), [scorers](../evaluation/metrics.ts) | [scorer regressions](../tests/unit/evaluation.test.ts); no model accuracy is inferred from parser or oracle test outputs |
| R10/R11/R12 labeled financial/duplicate/reconciliation outcomes | [rule annotations](../evaluation/datasets/rules-v1.json), [production-engine evaluator](../evaluation/rules.ts) | Six declared FIN.TOTAL cases, four duplicate-pair cases, four reconciliation cases; narrowly scoped synthetic diagnostics |
| R01–R05/R13/R18/R21 fault recovery and real-format coverage | [sequential test orchestrator](../scripts/test-system.ts), existing real-service suites and [OCR tests](../services/document-processor/tests/test_ocr_execution.py) | Actual worker SIGKILL/duplicate delivery, dependency outages and real OCR; [executed verification](testing-evaluation-verification.md) |
| R17 component and browser behavior | [Vitest projects](../vitest.config.ts), [RTL cases](../tests/components/review.test.tsx), [browser cases](../tests/e2e/workspace.spec.ts) | Focused accessible controls, real production browser workflows; CI retains reports |
| R23 latencies, throughput, OCR edits, resource samples, versions and cost availability | [live normalization evaluator](../evaluation/run.ts), [optional worker-backed capture](../evaluation/capture.ts), [optional provider smoke](../tests/live/provider.live.test.ts) | Exact declared normalization timing windows, separate queue waits, sampled container peaks; live quality/billed cost/representative business evaluation not run without required data/credentials |

See [policies and commands](testing-and-evaluation.md) and [actual results](testing-evaluation-verification.md).

## React workspace delivery

| Requirement | Implementation | Verification |
| --- | --- | --- |
| R01/R13 multiple uploads, independent outcomes, progress and retry | [upload/batch/job screens](../apps/web/src/pages/uploads.tsx), real manifest/binary APIs and persisted-unit polling | [mixed valid/corrupt batch browser flow](../tests/e2e/ingestion.spec.ts) |
| R09/R14/R17 evidence review, exact header/line corrections, reasons, audit and conflicts | [document workspace](../apps/web/src/pages/document.tsx), [invoice editor/history](../apps/web/src/pages/invoice.tsx), [bounded PDF renderer](../apps/web/src/pages/pdf-preview.tsx) | [real-service browser suite](../tests/e2e/workspace.spec.ts): revalidation, immutable versions, line edit, retained draft on 409, original page rendering |
| R15/R16 keyword/semantic/hybrid search and precise evidence navigation | [search screen](../apps/web/src/pages/search.tsx), organization-scoped server queries; explicit disabled-provider behavior | Keyword/hybrid document evidence and semantic unavailable browser cases; server acceptance covers vector provider behavior |
| R12 mapped PDF/spreadsheet comparison, ambiguity and stale history | [mapping/results UI](../apps/web/src/pages/reconciliation.tsx), [audited dispositions](../packages/business/src/services/public-api.ts), immutable comparison profiles | Real PDF/XLSX sheet-2 mapping, stale/recalculate and duplicate-CSV disposition browser cases |
| R18/R21 permissions, untrusted content, secure session and error states | [session](../apps/web/src/session.tsx), [validated API client](../apps/web/src/client.ts), escaped React text, API role/RLS guards | Viewer controls/403, foreign-document 404, no browser token storage, CSV script-text escaping and authenticated byte-range browser checks |
| R17/R20 responsive UI and bounded progressive retrieval | Route-level chunks, page/unit cursor navigation, 50-row/12-column source tables, four-million-pixel selected PDF page | Mobile width/error screenshot, bounded DOM/table navigation and production build; no 1,000-page measurement inferred |

See [frontend decisions](frontend.md) and [actual results](frontend-verification.md).
Earlier stage reports and the original baseline ledger below are retained as historical evidence.

## REST API delivery

| Requirement | Implementation | Verification |
| --- | --- | --- |
| R18 versioned API, limits, isolation, response schemas | [routes](../apps/api/src/routes/index.ts), [operation contracts/OpenAPI](../apps/api/src/http-contracts.ts), [boundary validation](../apps/api/src/middleware/contracts.ts) | [Supertest boundary tests](../tests/unit/public-api.test.ts), [real API suite](../scripts/api-acceptance.ts) |
| Review, immutable corrections, concurrency and audit | [review/history services](../packages/business/src/services/public-api.ts), [correction service](../packages/business/src/services/corrections.ts), versioned migrations | Real stale-version/revision conflicts, idempotent replay, old/new audit, validation runs, stale reconciliation and refreshed index checks |
| R15/R16 searchable current observations, tenant filters and provenance | [search service](../packages/business/src/services/search.ts), [embedding adapter](../packages/business/src/search/embedding.ts), [API worker](../apps/worker/src/api-work.ts) | Actual PostgreSQL FTS/pgvector/hybrid/filter checks using explicitly fake vectors; signed/stale cursors; keyword fallback; expired lease recovery |
| R18/R19 reprocessing, originals/previews and durable IDs | [public controller](../apps/api/src/controllers/public-api.ts), [ingestion retry](../packages/business/src/services/pipeline.ts), [outbox dispatcher](../apps/worker/src/dispatcher.ts) | Real PDF original/extracted preview/attempts, versioned full reprocessing, selected failed-unit retry and replay through the worker |

Scope and actual results: [API guide](api.md), [verification](api-verification.md). Preview is structured extracted content, not a newly generated raster image. Fake embedding checks measure transport and retrieval behavior only.

## Current cross-document reconciliation stage

| Requirement | Implementation | Executed verification |
| --- | --- | --- |
| R12 PDF/PDF and PDF/spreadsheet batch comparisons, original identifiers and evidence | [engine](../packages/business/src/reconciliation/engine.ts), [source loader](../packages/business/src/reconciliation/loader.ts), [sheet mapping](../packages/business/src/reconciliation/spreadsheet.ts), [versioned contracts](../packages/contracts/src/reconciliation.ts) | [19 focused cases](../tests/unit/cross-reconciliation.test.ts), [real-format acceptance](../scripts/reconciliation-acceptance.ts) |
| R08/R11 ambiguity, duplicates, one-to-many and line-item allocation | Explicit profile key/aggregation/fallback/FX rules; deterministic candidate graph; verified-total exclusion | Reordered rows/lines, repeated totals, ambiguous names, duplicate rows, missing invoices, currency differences, aggregation and line differences |
| R13/R19 durable asynchronous execution and tenant-scoped history | [shared job service](../packages/business/src/services/reconciliation.ts), [worker](../apps/worker/src/reconciliation.ts), outbox and immutable [migration 007](../prisma/migrations/202612130003_reconciliation/migration.sql) | Duplicate delivery, role/RLS guards, immutable results and expired-lease recovery in actual acceptance |
| R14 correction history and stale recalculation | [correction service](../packages/business/src/services/corrections.ts), invoice/document dependency triggers, fresh linked jobs | Actual header corrections preserve old rows; stale totals hidden; recalculation and correction during active work verified. See [report](reconciliation-verification.md) |

## Current deterministic financial stage

| Requirement | Implementation | Actual verification |
| --- | --- | --- |
| R07/R09/R10 evidence, abstention, decimals and financial conventions | [pure rules](../packages/business/src/validation/financial.ts), [policy](../packages/business/src/validation/policy.ts), [versioned contracts](../packages/contracts/src/financial.ts) | [47 focused cases](../tests/unit/financial-validation.test.ts): rounding, inclusive/exclusive/zero tax, discounts, credits, charges, missing evidence and invalid values |
| R11 tenant-scoped exact/fuzzy invoice candidates, separate from identical files | [candidate rules](../packages/business/src/validation/duplicates.ts), [parameterized repository](../packages/business/src/repositories/invoice-duplicates.ts) | Focused identity/missing-number/fuzzy/foreign-organization cases; controlled real database candidates; no merge/delete |
| R13/R19 immutable automatic/reviewed assessments and audit | [shared service](../packages/business/src/services/financial-validation.ts), [migration 006](../prisma/migrations/202612130002_financial_validation/migration.sql), extraction worker service integration | [financial acceptance](../scripts/financial-acceptance.ts), [extraction acceptance](../scripts/invoice-acceptance.ts); see [results](financial-validation-verification.md) |

## Current invoice-extraction stage

This supersedes historical stage notes below for invoice extraction. See
[scope and limits](invoice-extraction.md) and [verification](invoice-extraction-verification.md).

| Requirement | Implementation | Verification |
| --- | --- | --- |
| R06/R07 required fields, decimal strings, raw/normalized values, missing reasons and conflicts | [invoice v1 contracts](../packages/contracts/src/invoice.ts), [runtime grounding](../packages/business/src/invoice/validation.ts) | [observation/grouping tests](../tests/unit/invoice-extraction.test.ts) |
| R08/R09 multiple invoices, continuation, repeated rows, overlap, receipts and evidence | [IR atoms](../packages/business/src/invoice/input.ts), grouping, [prompt v1](../packages/business/prompts/invoice/v1/system.txt) | Grouping/receipt/chunk tests; real-model semantic quality unmeasured |
| R13/R19 worker-only calls, retries, partial results and provider errors | [worker](../apps/worker/src/invoice.ts), [real/fake adapters](../packages/business/src/invoice/provider.ts) | [worker retry/partial tests](../tests/unit/invoice-worker.test.ts), provider wire/error tests |
| R18/R21 tenant scope, injection boundary, immutable history, cancellation and spending | [shared service](../packages/business/src/services/invoice-extraction.ts), [migration 005](../prisma/migrations/202612130001_invoice_extraction/migration.sql), dedicated queue/outbox | [actual acceptance](../scripts/invoice-acceptance.ts): upload→IR→fake→invoices, replay, roles, RLS, concurrent reservations, lease recovery and cancellation |
| Provider integration and measured scope | Fixed HTTPS OpenAI Responses adapter, strict schema, explicit configuration | Transport-substitution tests executed; live call blocked by absent credentials; no accuracy/cost/large-document claim |

## Current adapter stage

| Scope | Implementation and executed checks | Remaining limits |
| --- | --- | --- |
| PDF/image OCR, rotation/deskew, digital/scan fusion | [PDF/image adapter](../services/document-processor/src/document_processor/pdf_adapter.py), [OCR](../services/document-processor/src/document_processor/ocr.py), [real OCR integration](../scripts/adapter-acceptance.ts) | Geometric OCR gating, table reconstruction from scans and broad accuracy need further evaluation. |
| Raw XLSX/XLS/CSV provenance and formula caches | [spreadsheet adapter](../services/document-processor/src/document_processor/spreadsheet_adapter.py), [real fixtures and tests](../services/document-processor/tests/test_adapters.py) | BIFF8 formula decompilation is limited; unsupported tokens are preserved. No formula evaluation or invoice interpretation. |
| Shared evidence representation | [Python IR](../services/document-processor/src/document_processor/intermediate.py), [TypeScript IR](../packages/contracts/src/intermediate.ts), [JSON Schema](../packages/contracts/ir/v1/intermediate.schema.json) | Financial field evidence/corrections are separate later services. |
| Bounded large-PDF processing | [sandbox benchmark](../services/document-processor/src/document_processor/benchmark.py), existing worker unit recovery/cancellation | Eight-page smoke run only; 1,000-page benchmark supplied but not executed or claimed. |

See [actual adapter verification](document-adapters-verification.md). The prior
ingestion/foundation maps below are historical for the scope superseded here.

> Implementation update: the [ingestion verification report](ingestion-verification.md) records executed upload, recovery, cancellation, partial-success and tenant-isolation tests. See [implemented scope and tradeoffs](ingestion.md). The original proposed mapping below remains historical and does not imply OCR, invoice extraction or benchmark completion.

Planning baseline: 2026-12-12. The original full-product map below is retained as a milestone plan. The current foundation coverage is listed separately here; a foundation check does not complete the corresponding full-product requirement. Actual execution evidence is recorded in [foundation verification](foundation-verification.md).

Requirement definitions: [requirements](requirements.md#testable-functional-and-engineering-requirements). Design references: [architecture](architecture.md), [data model](data-model.md). Milestone gates: [implementation plan](implementation-plan.md).

## Current ingestion coverage

| Requirement scope | Implementation | Executed tests and remaining limits |
| --- | --- | --- |
| R01 uploads | [streaming admission and sealing](../packages/business/src/services/uploads.ts), [signature detection](../packages/business/src/file-signatures.ts), [public routes/controllers](../apps/api/src/controllers/ingestion.ts) | [ten-group acceptance suite](../scripts/processing-acceptance.ts), [admission tests](../tests/unit/ingestion.test.ts), [browser upload](../tests/e2e/ingestion.spec.ts). All seven formats, independent failures, immutable hashes, safe keys and byte-duplicate advisory verified. Malware scanning remains later work. |
| R02–R04 digital/source normalization | [bounded parsers](../services/document-processor/src/document_processor/parsers.py), [private supervisor](../services/document-processor/src/document_processor/processing_api.py) | [actual parser/contract tests](../services/document-processor/tests/test_ingestion.py), acceptance fixtures for pages/frames/sheets/chunks. OCR and broad poor-scan accuracy remain unimplemented. |
| R09 evidence groundwork | Page-normalized text boxes and spreadsheet cell locators in immutable [artifacts](../prisma/schema.prisma) | Acceptance fetches actual PDF text/regions; Python checks quoted CSV records and XLSX cell addresses/raw formulas. Financial field evidence awaits extraction. |
| R13/R19 durable orchestration | [pipeline business service](../packages/business/src/services/pipeline.ts), [outbox dispatcher](../apps/worker/src/dispatcher.ts), [private runner](../apps/worker/src/processing.ts), [migration 004](../prisma/migrations/202612120004_ingestion_units/migration.sql) | Duplicate delivery, bounded retries/backoff, SIGKILL recovery, partial success, failed-unit retry, cancellation, versioned reprocessing and immutable partial artifacts passed. Python has no BullMQ/DB access. |
| R17/R18 UI and organization boundaries | [upload monitor](../apps/web/src/pages/uploads.tsx), authenticated API routes, tenant RLS/composite FKs | Two real Chromium tests; cross-organization documents/jobs/units/batches/artifacts return 404. Review/correction/search UI remains later work. |
| R20/R21 resource and untrusted-input boundaries | [policy snapshot](../packages/business/src/processing-policy.ts), [sandbox](../services/document-processor/src/document_processor/sandbox.py), container resource limits, private [version 2 contracts](../packages/contracts/processing/v2/request.schema.json) | [real OS enforcement checks](../scripts/sandbox-check.py); 1,000-page discovery/cancel, 1,001-page rejection and oversized manifest rejection. Full-scale extraction, peak-memory and throughput measurements remain unmeasured. |
| R24 temporary artifact cleanup | Durable `ObjectCleanup` records created before I/O; exact-key version/multipart deletion through scoped storage adapter | Real orphan object and failed/interrupted outputs return S3 404 after cleanup. Retention of committed results and backup/restore are separate future workflows. |

All executed outcomes and failures resolved during development are recorded in
[ingestion verification](ingestion-verification.md). These scoped results do not
complete the broader full-product requirements below.

## Foundation delivery baseline

| Requirements | Implemented foundation | Actual implementation and verification locations | Remaining scope |
| --- | --- | --- | --- |
| R02–R04 | Locked native PDF/image/spreadsheet dependencies and synthetic format compatibility checks | [processor configuration](../services/document-processor/pyproject.toml), [native tests](../services/document-processor/tests/test_dependencies.py), [fixtures](../tests/fixtures/README.md) | Document extraction/OCR units and legacy XLS corpus remain planned. |
| R09/R14 | Evidence/history/correction models and immutable database guards | [Prisma schema](../prisma/schema.prisma), [guard migration](../prisma/migrations/202612120002_tenant_search_guards/migration.sql), [integration suite](../scripts/integration.ts) | Evidence navigation and audited correction workflow remain planned. |
| R10/R12 | Decimal serialization, subtotal/tax validation and amount/currency reconciliation helpers | [financial services](../packages/business/src/financial.ts), [reconciliation](../packages/business/src/reconciliation.ts), [financial tests](../tests/unit/foundation.test.ts), [reconciliation tests](../tests/unit/reconciliation.test.ts) | Extraction-informed rules and document comparison remain planned. |
| R13/R19/R24 | Durable diagnostic commands/outbox, fenced attempts, terminal acknowledgement and recovery checks | [job service](../packages/business/src/services/jobs.ts), [execution service](../packages/business/src/services/execution.ts), [dispatcher](../apps/worker/src/dispatcher.ts), [integration](../scripts/integration.ts), [outage suite](../scripts/acceptance.ts) | Full document stages, failed-unit retry/cancel and backup/retention remain planned. |
| R15/R16 | PostgreSQL FTS and exact pgvector repositories with tenant/profile/dimension constraints | [search repository](../packages/business/src/repositories/search.ts), [SQL guards](../prisma/migrations/202612120002_tenant_search_guards/migration.sql), [integration](../scripts/integration.ts) | Public search, embeddings/provider, hybrid rank fusion and retrieval evaluation remain planned. |
| R17/R18 | React connected to actual Express API, JWT/OIDC-token middleware, roles, request limits/CORS/errors | [web](../apps/web/src/main.tsx), [API assembly](../apps/api/src/app.ts), [API tests](../tests/unit/api.test.ts), [browser test](../tests/e2e/foundation.spec.ts), [OpenAPI](../packages/contracts/public/v1/openapi.yaml) | Upload/review/search screens and interactive OIDC sessions remain planned. |
| R21/R22 | Validated secrets/configuration, distinct infrastructure roles, private processor, source/digest pins, Compose, locks and CI | [configuration](../packages/business/src/config.ts), [Compose](../compose.yaml), [migrations](../prisma/migrations/migration_lock.toml), [CI](../.github/workflows/ci.yml), [operation guide](foundation.md) | Malware scanner, untrusted parser execution, production deployment and full product security evaluation remain planned. |

The requested implementation paths supersede the initial proposed names: shared
Node services/adapters are under `packages/business`; the Python service is under
`services/document-processor`. Detailed future-product paths below are historical
planning destinations and should use these names when their milestones are implemented.

## Full-product milestone map

| Requirement | Design anchor | Planned implementation destination | Planned tests / assertions | Milestone | Status |
| --- | --- | --- | --- | --- | --- |
| R01 uploads | Architecture data flow; admission/object model | `apps/api/src/uploads/`, `packages/storage/`, `apps/web/src/uploads/` | T01 `tests/integration/uploads.test.ts`: all seven format families, per-file outcomes, interrupted multipart, stream limits, idempotent completion and immutable source version | M2, M7 | Planned |
| R02 PDF extraction/OCR | Architecture bounded processing; source/evidence model | `services/processor/src/pdf/`, `apps/worker/src/stages/extract.ts` | T02 `services/processor/tests/test_pdf.py`: digital/scanned/mixed pages, native header plus scanned table, ordering and duplicate suppression | M4 | Planned |
| R03 images/TIFF | Architecture bounded processing; transforms | `services/processor/src/images/` | T03 `services/processor/tests/test_images.py`: all frames, EXIF/rotation, deskew, low quality, corrupt frame and pixel cap | M4 | Planned |
| R04 sheets/XLS/CSV | Architecture spreadsheet flow; evidence/cells | `services/processor/src/tabular/` | T04 `services/processor/tests/test_tabular.py`: multi/hidden sheets, merged cells, XLS, formula cache absent/stale, date epoch, quoted multiline CSV, BOM/encoding and malformed rows | M4 | Planned |
| R05 corrupt/unsupported | Architecture errors/security | `services/processor/src/errors.py`, `packages/domain/src/processing/` | T05 `tests/integration/corrupt-inputs.test.ts`: corrupt/truncated/encrypted inputs, MIME spoof, parser crash and recoverable sibling units | M3–M4 | Planned |
| R06 structured financial fields | Architecture extraction/policy; invoice snapshots | `packages/providers/`, `packages/domain/src/extraction/` | T06 `tests/integration/extraction.test.ts`: annotated header/line fields, credit notes, leading-zero identifiers, dates/currency; real-provider evaluation separately | M5, M9 | Planned |
| R07 nulls/uncertainty | Architecture LLM contract; InvoiceField status | `packages/contracts/extraction/`, `packages/domain/src/extraction/validate.ts` | T07 `tests/contracts/extraction.test.ts`: absent/conflicting fields, invalid JSON, refusal, fake evidence, model confidence and output overflow | M5 | Planned |
| R08 multiple/spanning invoices | Architecture grouping/generations; grouping/lineage | `packages/domain/src/grouping/`, `apps/web/src/review/grouping/` | T08 `tests/integration/grouping.test.ts`: two invoices on one page, cross-window invoice, continuation rows, single long invoice, uncertain boundary and split/merge history | M5, M7 | Planned |
| R09 evidence | Private contract; evidence locators | `packages/contracts/processing/v1/`, `packages/domain/src/evidence/`, `apps/web/src/evidence/` | T09 `tests/contracts/evidence.test.ts` and `services/processor/tests/test_coordinates.py`: transformed rectangles, Unicode code-point offsets, correct page/cell navigation, immutable artifact hash | M4–M5, M7 | Planned |
| R10 Decimal validation | Architecture financial policy; numeric model | `packages/domain/src/financial/` | T10 `packages/domain/tests/financial.test.ts`: Decimal properties, quantity/discount/tax/total, credit, tolerance boundaries, unknown/stale operands and precision overflow | M6 | Planned |
| R11 duplicates | Architecture duplicate flow; DuplicateCandidate | `packages/domain/src/duplicates/` | T11 `tests/integration/duplicates.test.ts`: identical bytes, changed scans, ambiguous supplier/number collision, independent records and no cross-tenant existence leak | M6 | Planned |
| R12 comparisons | Architecture compare policy; match/finding model | `packages/domain/src/comparison/`, `apps/api/src/comparisons/`, `apps/web/src/comparisons/` | T12 `tests/integration/comparisons.test.ts`: PDF/PDF and PDF/XLSX/XLS/CSV, reordered/missing/extra lines, many rows per invoice, ambiguous ties, both-side evidence and pinned revisions | M6–M7 | Planned |
| R13 status/retry/partial | Architecture execution/generations; attempts/checkpoints | `apps/worker/src/orchestration/`, `apps/api/src/runs/`, `apps/web/src/monitor/` | T13 `tests/integration/recovery.test.ts`: crash before/after commit, failed-only retry, cancellation fencing, partial usable output, progress count and no duplicated entity | M3, M7 | Planned |
| R14 corrections/audit | Architecture current projections; snapshots/corrections | `packages/domain/src/review/`, `apps/api/src/invoices/`, `apps/web/src/review/` | T14 `tests/integration/corrections.test.ts`: stale If-Match, append-only history, reason/actor, null correction, revalidation/index invalidation and reprocess rebase | M7–M8 | Planned |
| R15 keyword search | Architecture search; SearchChunk/Generation | `packages/db/src/search/keyword.ts`, `apps/api/src/search/` | T15 `tests/integration/search-keyword.test.ts`: full text, identifier punctuation/zeros, filters, evidence snippets, stable cursors, corrected/deleted projection consistency | M8 | Planned |
| R16 semantic/hybrid | Architecture search/profile; ChunkEmbedding/SearchTask | `packages/db/src/search/vector.ts`, `apps/worker/src/stages/embed.ts`, `apps/web/src/search/` | T16 `tests/integration/search-hybrid.test.ts`: asynchronous query embeddings, dimensions/models, fusion, selective tenant filters vs exact baseline, outage fallback and reindex race | M8–M9 | Planned |
| R17 React UI | Architecture public/UI flow | `apps/web/src/` | T17 `tests/e2e/review-flow.spec.ts`: upload-monitor-evidence-correct-compare-search, keyboard/error states, many-page/line pagination and no eager full-source download | M7–M8 | Planned |
| R18 REST/auth/tenant roles | Architecture REST/isolation; Membership/RLS | `apps/api/src/auth/`, `packages/domain/src/authorization/`, `packages/db/src/tenant.ts` | T18 `tests/security/authorization.test.ts`: every endpoint × role × two tenants, 401/403/404 behavior, revoked membership, counts/snippets/artifacts and no inline OCR/provider call | M2–M9 | Planned |
| R19 orchestration/Python boundary | Architecture private v1; unit fencing/outbox | `apps/worker/src/`, `services/processor/src/api/`, `packages/contracts/processing/v1/` | T19 `tests/contracts/processing-v1.test.ts` and `tests/integration/orchestration.test.ts`: TS/Pydantic parity, private auth, scoped URLs, expiry/lost reply, schema mismatch, DB-free Python and Redis reconstruction | M3–M5 | Planned |
| R20 1,000-page/resource bounds | Architecture bounded execution; manifest/checkpoints | `apps/worker/src/scheduler/`, `services/processor/src/runner/` | T20 `tests/performance/large-documents.ts`: 1,000 digital/scanned/mixed pages, 1,000-page single invoice, poisoned page, process-tree RSS, scratch, concurrency/queue bounds, fairness and exact committed coverage | M4 diagnostic, M9 release | Planned |
| R21 untrusted input | Architecture security; quarantine/capabilities | `services/processor/src/security/`, `packages/storage/`, `apps/api/src/security/`, `infra/` | T21 `tests/security/untrusted-documents.test.ts`: scanner fail-closed, ZIP/pixel bombs, prompt injection, SSRF/redirects, traversal, XSS, macro/links disabled, export safety, process kill and log redaction | M2–M9 | Planned |
| R22 Compose/Prisma/dependencies | Architecture baseline; migration rules | `infra/compose.yaml`, `prisma/migrations/`, Node/Python lockfiles | T22 `tests/integration/environment.test.ts` and `migrations.test.ts`: exact-version smoke matrix, cold boot, healthcheck/init, extension/RLS/custom SQL, prior-schema upgrade, durable restart and clean generation | M1–M9 | Planned |
| R23 evaluation | Requirements protocol; M9 reporting | `evaluation/runner/`, `evaluation/manifests/`, `evaluation/results/` | T23 `evaluation/tests/test_metrics.py`: known metric fixtures and denominator/leakage checks; execute frozen actual holdout and record raw/report outputs, not fixture metrics as product accuracy | M9 | Planned |
| R24 operations/retention/recovery | Architecture operations; RLS/purge/tombstones | `apps/worker/src/maintenance/`, `infra/observability/`, `docs/runbooks/` | T24 `tests/integration/retention-recovery.test.ts`: revoke reads before purge, legal hold, in-flight cancellation, artifact/search removal, redaction, backup+object restore and pending-job reconciliation | M9 | Planned |

## Coverage of the requested stack and boundaries

| User constraint | Requirements / milestone evidence to produce |
| --- | --- |
| React.js + Vite + TypeScript | R17/R22; M1 build and M7/M8 browser flow |
| Node.js + Express + TypeScript | R18/R22; M2 public API/OpenAPI/auth tests |
| Node workers + Redis + BullMQ | R13/R19/R20; M3 durability/fairness and M9 fault trials |
| Python private bounded processing | R02–R05/R09/R19–R21; M3 contract and M4 parser tests |
| pandas/openpyxl/XLS/CSV readers | R04/R10/R20; M1 native reader compatibility, M4 parsing, M6 precision/cache cases |
| Configurable LLM API | R06–R08/R16/R19/R23; M5 adapter capability tests, M9 real measurements |
| PostgreSQL + Prisma migrations | R14/R18/R22/R24; M2 schema/RLS, M7 immutable revisions, M9 restore |
| pgvector + PostgreSQL FTS | R15/R16/R18/R22; M8 migration/index/query tests and M9 recall/latency |
| S3-compatible storage + local MinIO | R01/R09/R19/R21/R22/R24; M1 source-pinned MinIO build, M2 version sealing, M9 retention/restore |
| Docker Compose | R20–R22; M1 reproducible bounded local topology |
| Node owns DB writes; no inline OCR/LLM | R18/R19; M2 handler spies/network-boundary integration, M3 Python image lacks DB secrets/client, M8 asynchronous query embedding |
| Evidence, Decimal, history, tenant scope, untrusted data | R09/R10/R14/R18/R21; tests span M2–M9 and cannot be deferred to UI validation alone |

## Measurement ledger

Current R20/T20 performance implementation: [`benchmarks/run.ts`](../benchmarks/run.ts),
incremental synthetic source generation, service cgroup samples, durable attempt
timing, bounded processor capacity/cache, worker interruption, repeated delivery,
partial retry and explicit page/pixel failures. See the
[protocol](performance-benchmark.md) and [actual verification](performance-verification.md).
The historical planning baseline below is retained separately from measured runs.

| Capability / claim | Engineering target or planned evidence | Measured value as of baseline |
| --- | --- | --- |
| Accepted formats / extraction behavior | R01–R08 fixture families | Not implemented; not measured |
| Approximately 1,000-page processing | R20 bounded digital/scanned/mixed/single-invoice trials | Not implemented; not measured |
| Memory/concurrency/disk bounds | Requirements initial resource table, T20 process-tree samples | Not measured |
| Financial accuracy / false invention / evidence | Held-out T23 per-field and per-stratum report | Not measured |
| Throughput / latency / fairness | Declared-host workload replay with page/OCR mix, T20/T23 | Not measured |
| LLM/embedding cost | Actual token/request/charge records or explicitly dated estimates | No provider selected; not measured |
| Duplicate/comparison quality | Held-out pair/row annotations and T23 precision/recall | Not measured |
| Search quality / filtered ANN recall | Labeled queries, exact vector baseline and T15/T16/T23 | Not measured |
| Tenant isolation / security | T18/T21 real-service adversarial suites | Not tested |
| Recovery RPO/RTO / retention | T24 recorded restore and purge drill | Not measured |
| Dependency compatibility | Official-document baseline in architecture; exact lock/build smoke matrix in M1 | Documentation checked; no install/build executed |

## Maintaining this map

Current operational stage (14 December 2026) adds the following concrete evidence;
see [operations verification](operations-verification.md) for commands and limitations.

| Control | Implementation | Verification |
| --- | --- | --- |
| JWT lifetime, roles and organization authorization | authentication service, tenant repositories/RLS, retention visibility middleware | `tests/unit/api.test.ts`, `scripts/operations-acceptance.ts` |
| Private processing / bounded parsers / cache erasure | `processing_api.py`, contracts/v2, sandbox limits, signed storage references | `test_ingestion.py`, real processing/security acceptance |
| Audited retention and all-version object/database/index deletion | `services/retention.ts`, storage adapter, operations migrations, dispatcher | `scripts/operations-acceptance.ts` including outage/retry and surviving source |
| Graceful shutdown and dependency recovery | shared lifecycle helper, API/worker entrypoints, durable outbox/leases | `operations.test.ts`, real active-upload/worker and Redis outage drills |
| Tenant metrics, private queue scrape and budgets | operations service, worker metrics, embedding ledger, existing invoice reservations | operations and embedding-budget acceptance, metrics authorization unit test |
| Backup/restore and migration recovery | encrypted backup/isolated restore scripts and runbook | local drill: 38 table counts, 2,372 referenced object hashes; production PITR not run |
| Redaction / configuration / dependency review | logger sanitizer, secret files, production TLS validation | `operations.test.ts`, npm/pip-audit reports, declared-license inventory |

After a milestone, replace proposed paths with actual relative links/symbols, add executed test IDs/report links and timestamp/version/config, and update each row to `implemented`, `verified`, or `blocked` only with evidence. Preserve failed/partial results and denominators. A passing fake-provider fixture does not establish live-model extraction quality; a synthetic stress run does not establish business throughput. Requirements changes require coordinated edits to acceptance criteria, architecture/data invariants, tests and release gates.

M0 was the planning-only delivery. Foundation verification now covers the concrete
subset above; the historical measurement ledger remains the original baseline.
See the current report before interpreting a historical `not tested` entry as
the status of today's foundation.
