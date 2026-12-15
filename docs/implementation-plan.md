# Ordered implementation plan

> Frontend delivery: the routed React workspace, real API queries/forms, source review,
> optimistic header/line corrections, review/search/history, spreadsheet mapping and
> reconciliation disposition/recalculation are implemented. See [frontend scope](frontend.md)
> and [executed verification](frontend-verification.md). Earlier milestone notes below
> are retained history; corpus quality and 1,000-page browser performance remain unmeasured.

> REST API delivery: versioned routes/contracts, resource/history reads, optimistic audited reviews
> and corrections, source authorization, persistent keyword/vector/hybrid indexing, worker query
> embeddings, reindexing and selected-unit retry are implemented. See [API verification](api-verification.md).
> The dedicated review/search frontend, real-model relevance evaluation and large-corpus search
> performance remain subsequent milestones; deterministic fixture checks do not establish those capabilities.

> The reconciliation module and audited correction service are implemented and
> locally verified. Profile/mapping editor UI and broader corpus/scale evaluation
> remain later work. See [implemented scope](reconciliation.md) and
> [executed checks](reconciliation-verification.md).

> Deterministic financial rules and duplicate-candidate persistence are implemented
> and tested. See [policies and limitations](financial-validation.md) and
> [executed checks](financial-validation-verification.md). Wider tax policies,
> supplier-resolution UI and large-corpus duplicate evaluation remain later work.

> Current invoice milestone: extraction contracts/prompts, bounded worker calls,
> provider failures/budgets, deterministic grouping tests and immutable persistence
> are implemented. See [scope](invoice-extraction.md) and [executed checks](invoice-extraction-verification.md).
> Live-provider evaluation, financial rule execution and review/correction UI remain future work.

> The adapter portion of M3 is implemented: page OCR and mixed-text fusion, image
> transforms, raw spreadsheet provenance, IR v1 and real OCR integration. See the
> [adapter guide](document-adapters.md). Financial interpretation and held-out
> quality evaluation remain later milestones; no 1,000-page result is inferred from fixtures.

> Implementation update: M1 foundation and the M2 upload/durable-unit orchestration scope are implemented, together with bounded digital PDF/spreadsheet normalization from M3. OCR, invoice grouping and extraction remain subsequent work. See [implemented ingestion scope and deviations](ingestion.md) and [actual verification](ingestion-verification.md). Original milestone estimates and proposed features below are historical targets.

Planning baseline: 2026-12-12. Only M0 planning artifacts are delivered in this change. All code paths, migration names and test paths below are proposed destinations, not existing implementation. No product benchmark or evaluation has run. See [requirements](requirements.md), [architecture](architecture.md), [data model](data-model.md) and [traceability](traceability.md).

## Working rules and proposed layout

Preserve existing work on every future pass: inspect Git status/files and applicable `AGENTS.md` before changes, follow any newly established conventions, and do not initialize Git or overwrite files without a task need. The inspected workspace is currently empty apart from these planning documents. Do not implement later milestones until this planning-first deliverable is complete.

```text
apps/web/                         React + Vite + TypeScript
apps/api/                         Express REST/auth/controllers
apps/worker/                      BullMQ handlers/dispatcher/reconciler
packages/contracts/               public and processing schemas/generated types
packages/domain/                  authorization/decimal/extraction/review services
packages/db/                      Prisma client and tenant repositories
packages/storage/                 S3 capability/version adapters
packages/providers/               LLM + embedding adapters/fakes
services/processor/               FastAPI + bounded parser subprocesses
prisma/schema.prisma
prisma/migrations/                reviewed versioned SQL
infra/                            Compose, Dockerfiles, init and local profiles
tests/contracts/                  TS/Python schema golden fixtures
tests/integration/                real service tests
tests/e2e/                        browser tests
tests/security/                   adversarial/tenant tests
tests/performance/                resource and workload harness
evaluation/                       manifest/annotations/runner/results
docs/                             these planning documents and later runbooks
```

Use a TypeScript workspace with shared contracts/domain packages and an independently locked Python project. Keep business logic out of Express controllers and BullMQ transport handlers; Python only parses/transforms and emits artifacts. Choose the smallest abstractions that enforce those boundaries.

## M0 — Planning and acceptance baseline

Dependencies: none. Status: delivered as documentation only.

Deliver all five requested documents with requirement/test IDs, assumptions, explicit service boundaries, immutable data design, ordered gates, official dependency sources, and targets distinguished from measurements. Record that the repository had no instructions or existing code. Validate relative links, requirement coverage and consistent naming/resource bounds.

Exit gate: planning artifacts exist and agree; no test or measurement is falsely claimed as implemented. Open business settings remain visible rather than blocking useful architecture work.

## M1 — Compatibility lock and reproducible local infrastructure

Dependencies: M0. Status: planned.

- Resolve exact supported patches from the [documentation baseline](architecture.md#dependency-baseline-and-official-documentation), inspect official engine/peer/platform metadata, generate Node and Python lockfiles, capture a dependency/license inventory and security scan. Verify TypeScript 5.9 peer compatibility, Express types, Prisma CLI/client/adapter parity, BullMQ 6 Redis/ioredis peers, Python native wheels and Tesseract language-data versions. Resolve the decimal, OIDC/session, scanner and test/telemetry libraries using their official docs before selecting versions.
- Pin Node/Python/DB/Redis/base image digests. Build local MinIO from a reviewed immutable source commit and pinned toolchain; record source SHA, license, image digest and rebuild instructions. Do not use an unmaintained legacy binary merely for convenience. If a source build is unavailable or unsafe, record the concrete blocker and propose an explicit user-approved substitute; do not silently replace requested MinIO.
- Add Compose private networks, bounded resources, persistent DB/Redis/object volumes, healthchecks and init jobs, .env example without credentials, frontend dev proxy, log redaction and local identity/provider fakes. Keep processor/Redis/DB internal and the browser's MinIO endpoint localhost-scoped.
- Smoke test React build, Express startup, Prisma PostgreSQL connection/migration, pgvector and FTS round-trip, BullMQ Redis enqueue/retry, Python imports/native PDF render/OCR, XLSX/XLS/CSV readers, and MinIO multipart upload/versioned download/checksum/expired capability behavior. A standalone library's support claim is not a substitute for this matrix.

Exit gate: T22 infrastructure subset passes from a clean environment; record actual runtime versions, commands, OS/architecture and failures. No application quality/capacity claim yet. Revisit a selected family if a real peer/native conflict occurs and document the reason.

## M2 — Tenant persistence, authentication and public contracts

Dependencies: M1. Status: planned.

- Establish Prisma migrations for organization/membership/policy, object/document/upload, run/unit/attempt/outbox/idempotency and RLS. Use a separate migration owner. Add tenant repositories and shared role/authorization services.
- Implement OIDC/session/CSRF and trusted active-organization resolution. Disable development identity stub outside explicit local mode. Specify `/api/v1` OpenAPI request/response/error/idempotency/pagination schemas.
- Add batch upload allocation/completion with streamed storage, exact-version sealing, size/type admission and asynchronous quarantine scan/probe commands. Public handlers return 202 after DB transaction and never call OCR/provider APIs.
- Add status/read endpoints and per-file UI skeleton so storage/admission/auth can be exercised without extraction.

Exit gate: T01/T18 core, T21 admission and T22 migrations pass with two organizations, every role, pooled DB reuse, malformed input, multipart interruption, repeated completion and DB/queue outages. Seeded schema upgrade preserves tenant data.

## M3 — Durable orchestration and private processing contract

Dependencies: M2. Status: planned.

- Implement outbox dispatcher, DB-fenced unit claims/checkpoints, BullMQ retry/backoff/dead-letter semantics, reconciler, cancellation, per-document and tenant fairness, distributed processor permits and resource observations.
- Publish processing v1 JSON Schemas and generated TS/Pydantic types; implement FastAPI service identity, allowed storage capabilities, fixed argument subprocess runner, hard deadlines, sandbox, artifact manifests and cleanup.
- Provide deterministic fake processor/provider behaviors for expiry, malformed response, partial output, timeout, crash and lost reply. Complete status/retry/cancel endpoints and unit monitoring.
- Bound capability allocation: Node authorizes a fixed maximum chunk/manifest output set per request; if parsing needs more outputs it stops with a continuation. Python cannot request an arbitrary tenant/key and cannot list the bucket. Use a Node internal capability-refresh endpoint only if needed, authenticated and tied to the active lease/output manifest budget.

Exit gate: T13/T19/T20 scheduling and T21 private-boundary cases pass under duplicate deliveries, worker kills before/after commit, expired leases, source version changes, Redis flush/loss and API restarts. A provider call may execute twice after lost reply; authoritative result is committed once and usage remains auditable.

## M4 — Bounded source extraction and evidence

Dependencies: M3. Status: planned.

- Implement pdfplumber native text/region extraction, pypdfium2 rendering in isolated processes, Tesseract OCR and Pillow orientation/preprocessing; detect scanned regions of mixed pages. Preserve native/OCR artifacts and map transformed rectangles to original coordinates.
- Implement TIFF frame enumeration and frame failures; apply all pixel/file/page/process limits before large allocations. Clean closed handles, scratch/cache and orphaned artifacts.
- Implement openpyxl read-only XLSX sheet iteration, xlrd on-demand XLS, bounded pandas normalization, and CSV dialect/encoding/logical-record parsing. Preserve cell type/raw values/date epoch/merged regions and formula/cache limitations; never execute workbook content.
- Persist source-unit manifests, text/row chunks, coordinate transforms and evidence references through Node commits. Add preview/read API and paginated source viewer.

Exit gate: T02/T03/T04/T05/T09 pass on fixtures covering every format, all/hidden sheets, frames, corrupt bodies and Unicode offsets. Run an early 1,000-page resource test (T20) and publish diagnostic measurements, without claiming final quality or production capacity. Reopen/skip and global workbook memory limits must be observed and disclosed.

## M5 — Invoice grouping and structured LLM extraction

Dependencies: M4. Status: planned.

- Implement grouping revisions and region memberships, within-page splits, cross-window continuation and uncertain-boundary review. Multiple-page long invoices use staged extraction and bounded field reduction, with line items stored independently.
- Implement the provider-neutral structured extraction adapter and fake; configure endpoint/model/secret/residency policy, strict local schema/evidence validation, refusals, null reasons, explicit policy-derived values, token budgets and rate limiting.
- Add immutable extraction/invoice/field/line snapshots and provider usage. Surface extraction fields, provenance and review-required reasons through REST/UI. Do not mark a model response financially correct solely because it validates against JSON Schema.

Exit gate: T06/T07/T08/T09/T19 provider-contract tests pass on deterministic fixtures, including two invoices on one page, one invoice over windows, a 1,000-page single-invoice synthetic case with many lines, missing total, conflicting headers, refusal, injection and truncated output. No silent loss of lines/evidence. Live provider quality remains a measured evaluation concern for M9.

## M6 — Decimal validation, duplicates and cross-verification

Dependencies: M5. Status: planned.

- Implement versioned financial normalization/rounding/tax rules using decimal strings/numeric and selected Decimal library; emit pass/fail/not_evaluable with exact operands and evidence. Preserve precision and unsupported formula/tax limitations.
- Implement same-tenant SHA-256 and normalized invoice-identity duplicate candidates, supplier ambiguity and human resolution. No automatic destructive merging.
- Implement asynchronous PDF-to-PDF and PDF-to-XLSX/XLS/CSV comparisons with mapping preview, pinned revisions, one-to-many rows, deterministic matching, ambiguous alternatives, both-side evidence and delta findings.

Exit gate: T10/T11/T12 pass signed/credit, multiple-tax, discount/shipping, rounding, unknown-currency, stale-cache and ambiguous-row fixtures. Compare results survive changes to active revisions as historical snapshots; unauthorized candidates are never exposed.

## M7 — Audited corrections and complete review workflow

Dependencies: M6. Status: planned.

- Implement If-Match snapshot edits, correction reasons/audit, manual nulls, review decisions, split/merge lineage and explicit correction-rebase behavior on reprocess. Enforce append-only permissions and transactional effective pointers.
- Complete React upload/monitor/detail/evidence/correction/history/retry/cancel/compare screens, paginated invoice lines and lazy previews. Show processing completeness separately from review/validation/index status.
- Recompute validation and invalidate derived comparisons/index projections via outbox; UI labels historical and pending findings. Provide keyboard navigation, error focus and accessible input labels.

Exit gate: T14/T17 plus browser portions of T01/T09/T12/T13/T18 pass, including two simultaneous editors, crash after correction commit, reprocess with existing human edits and regrouping. No original extraction is overwritten.

## M8 — Tenant-scoped keyword, vector and hybrid search

Dependencies: M7. Status: planned.

- Add reviewed SQL migrations for tsvector/GIN and pgvector/profiles, source/effective projections and generation activation; indexes include tenant/filter constraints and approved vector dimensions.
- Implement keyword/exact-identifier lookup; worker embedding generation; asynchronous semantic-query embedding; filtered exact vector baseline; versioned reciprocal rank fusion. Add ANN only after filtered recall comparison and query-plan evidence.
- Add REST/UI search with evidence-linked snippets, filters, pagination, partial/degraded state and current-revision checks. Corrections suppress stale financial projections; retained source text is labeled accordingly. Provider outage preserves keyword mode.

Exit gate: T15/T16/T18 search isolation passes over two tenants, rare filters, model/dimension upgrades, revoked membership, deleted documents, index rebuilds and corrections. Measure Recall@10/latency with the chosen data/profile; do not attribute an improvement to hybrid/ANN without results.

## M9 — Evaluation, resilience, operations and pilot release gate

Dependencies: M8 and all previous gates. Status: planned.

- Prepare/adjudicate/freeze the [evaluation corpus](requirements.md#evaluation-protocol) and run the full deterministic, integration, browser/security and real-provider evaluations. Keep holdout independent of development templates/corrections. Record annotated data permissions and hashes.
- Run 1,000-page digital/scanned/mixed and single-long-invoice trials under declared caps, concurrent small/large tenant load, poison pages, parser kill/OOM, source/Redis/DB/provider failures, retry/cancel and full restart. Assert exact coverage and no duplicate committed outputs. Capacity tests vary page distribution, OCR share and concurrency, not just file count.
- Implement/run retention purge, legal-hold enforcement, backup/restore and DB-driven queue reconstruction drills. Add queue-age/provider/error/resource alerts, redacted traces, operator retry and recovery runbooks. Log actual drill RPO/RTO and loss/corruption observations.
- Emit `evaluation/results/<run-id>/metrics.json`, `report.md`, version/config/corpus manifest hashes, per-document outputs, raw timings/resource samples, token/charge provenance and failed/excluded samples. Mark unavailable metrics `not_measured`; estimates are labeled. Publish quality/coverage versus abstention and per-format/language results, not only an aggregate.
- Resolve business settings: identity provider, retention/legal hold, provider data residency, currency/tax tolerances, accepted quality thresholds and target load mix. Use measured data to choose replica counts and any auto-approval policy. Until explicitly accepted, all uncertain financial results require review.

Exit gate: T01–T24 required suites pass; measured targets in requirements meet the declared profile or documented deviations are accepted before pilot. Real evaluation report exists with reproducible measurements and honest limitations. Missing provider/data/thresholds leave that gate incomplete rather than a fabricated pass. Production HA, compliance certification and payment approval remain separate future work.

## Verification and reporting policy

| Check class | Required evidence |
| --- | --- |
| Type/build/contract | `tsc`, frontend production build, Python lint/type checks, schema generation drift and TS/Pydantic golden fixtures with exact versions. |
| Deterministic unit/property | Financial Decimal edge cases, normalization, grouping/state transitions, evidence transforms, logical CSV records and policy calculations. Test invariants, not just mocks reproducing implementation. |
| Integration/security | Real PostgreSQL+pgvector, Redis/BullMQ and MinIO; migration/RLS/role/idempotency/outbox/checkpoint/retention tests and hostile fixture sandbox behavior. |
| Browser | Core upload-review-correct-compare-search flows, accessibility and bounded rendering with realistic paginated data. |
| Quality/resource | Frozen holdout plus separate stress corpus, exact hardware/config, failure/abstention/coverage denominators and raw samples. |

M1 chooses the actual test tools before claiming commands are runnable. Tests should be introduced with the behavior they verify; a test filename in the traceability map is a work item, not proof. Later changes update status and link actual implementation paths and reports. Do not broaden tests once appropriate checks pass without a new change/failure/unresolved concern.

## Risks and decision triggers

Operational application hardening is implemented in the established boundaries:
admin retention/purge, resource visibility, content-free operations metrics,
embedding spending reservations, bounded drains, encrypted local backup/isolated
restore, secret-file loading and redaction. Verification and deployment gaps are
tracked in [operations-verification.md](operations-verification.md),
[operations.md](operations.md) and [dependency-review.md](dependency-review.md).
Production identity provisioning/TLS, monitoring/alerts, legal holds, native/OCI
scanning and off-host/PITR recovery remain release work; this milestone does not
represent production certification.

| Risk | Mitigation / trigger |
| --- | --- |
| Unknown daily pages/peaks | Gather real mix and replay it in M9; scale by queue age and measured CPU/provider budgets. No promised documents/day today. |
| Long-invoice grouping/LLM context | Region-level extraction, durable open boundaries, line artifacts and reviewer resolution; evaluate spanning/split cases separately. |
| XLS/global workbook memory or stale formula caches | Hard resource caps, on-demand/read-only parsers, explicit not_evaluable findings; reject rather than conceal omission. |
| MinIO source distribution / dependency drift | M1 source-pinned build and compatibility matrix; periodic supported-patch updates with regression checks. |
| External model refusal/drift/rate/cost | Versioned adapters/policies, bounded retries, nulls and review, usage measurement and frozen regression corpus; no generic compatibility claim. |
| Corrected versus indexed values | Effective revision pointers, stale projection suppression, outbox regeneration and correction-search race tests. |
| Tenant leaks in raw/vector queries or storage | Composite FKs, RLS, parameterized scoped SQL, capability authorization and adversarial tests over every public endpoint. |
| At-least-once transport / paid call duplication | DB fencing/idempotent commits, artifact checksums and reconciler; report external duplicate charges if they occur. |
| Deleted evidence versus audit retention | Configured hold/retention policy, immediate visibility revocation and audited purge/tombstones; no claim that immutable history overrides lawful retention settings. |
