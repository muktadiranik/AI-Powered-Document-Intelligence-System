# Data model and persistence invariants

Google sign-in reuses `Organization`, `User` and `Membership`. Migration
`202612160002_google_self_registration` atomically creates a private organization,
Google-subject user, admin membership and `google_account_registered` audit for a
new account. Advisory locking serializes concurrent registration by subject.
Existing memberships are reused; revoked identities are never recreated or
automatically reinstated. The narrow `google_account_workspace` function accepts
no target organization or requested role. No invitation is required to register.

For compatibility, an existing owner-created invitation has
issuer `google-invitation` and the normalized primary email as its pending subject.
An active, verified login binds that same user UUID to Google's canonical issuer
and stable `sub`, preserving role, organization and relational history. Migration
`202612160001_google_identity_binding` exposes only the tenant-checked binding
function; the API cannot generally write users/memberships. Acceptance and operator
provisioning/revocation append audit events. Browser sessions live in Redis;
no separate relational password/session table or
automatic domain enrollment is introduced. See [Google authentication](google-authentication.md).

> API/search migrations add immutable `ReviewDecision` records, correction replay hashes/keys,
> generation-fenced `SearchIndexState`, and tenant/profile-scoped `SearchQueryCache` entries.
> Reviews increment invoice revision separately from extraction version. Corrections append versions
> and trigger atomic reconciliation/search invalidation. Search jobs/attempts reuse `ProcessingJob`
> and outbox records; document IDs live in job options so index jobs do not consume ingestion run versions.
> pgvector and SQL functions remain versioned custom migrations. See [API semantics](api.md).

> Migration 007 adds immutable `ComparisonProfile`, `ReconciliationSourceBinding`
> and `ReconciliationInvalidation` records, source/profile snapshots on asynchronous
> reconciliation jobs, and atomic stale triggers. Manual corrections append
> extraction/line/evidence versions and audits; old result rows remain unchanged.
> See [reconciliation persistence](reconciliation.md).

> Financial migration 006 adds immutable tenant-scoped `FinancialValidationRun`
> snapshots, policy/input hashes and reviewer attribution, plus finding severity,
> affected fields and review flags. Extracted observations remain immutable;
> expected calculations live only in findings. See [financial persistence](financial-validation.md).

> Invoice migration 005 adds tenant-scoped `InvoiceLlmCall` history with input,
> prompt/schema/model provenance, durable decimal spending reservations, usage and
> validated response checkpoints. It adds line code/unit/amount columns. Invoice
> versions retain extracted fields separately from calculated fields and link
> evidence to immutable source artifacts. See [invoice invariants](invoice-extraction.md).

For `invoice-1.0-evidence-v3`, each call's schema hash covers its input-bound
source-ID enum; the job-level audit hash covers the base template. The original
input hash, prompt, policy and provider response remain available for verification.
Earlier v1/v2 call hashes keep their original meaning. No database migration is
required for this versioned policy/contract change.

> Normalized artifacts now use `ir-1.0`, binding document/unit IDs to versioned
> text/table observations, source locators, transforms, warnings and actual engine
> metadata. Formula/cache observations remain raw artifacts, separate from invoices.
> Existing relational schema and immutable history guards apply; no schema reset was needed.

> Implementation update: [migration 004](../prisma/migrations/202612120004_ingestion_units/migration.sql) adds upload manifests/leases/errors, current run/version/source snapshots, independently leased units, attempts, per-unit outbox generations and tenant-scoped cleanup intents. Immutable source/artifact versions, organization-composite foreign keys and separate review state remain enforced. See [ingestion details](ingestion.md) and [actual verification](ingestion-verification.md). The original future-product model below is preserved.

Planning baseline: 2026-12-12. Logical schema proposal only; there is no Prisma schema or migration in this workspace yet. PostgreSQL is authoritative; all relational writes, including audit, checkpoints and search materialization, belong to shared Node application services. See [architecture](architecture.md) for service contracts and [requirements](requirements.md) for acceptance criteria.

## Core relationships

```mermaid
erDiagram
    ORGANIZATION ||--o{ MEMBERSHIP : has
    USER ||--o{ MEMBERSHIP : joins
    ORGANIZATION ||--o{ DOCUMENT : owns
    DOCUMENT ||--o{ STORED_OBJECT : stores
    DOCUMENT ||--o{ PROCESSING_RUN : processes
    PROCESSING_RUN ||--o{ PROCESSING_UNIT : schedules
    PROCESSING_UNIT ||--o{ UNIT_ATTEMPT : retries
    UNIT_ATTEMPT ||--o{ UNIT_RESULT : produces
    UNIT_RESULT ||--o{ ARTIFACT : references
    PROCESSING_RUN ||--o{ SOURCE_UNIT : discovers
    SOURCE_UNIT ||--o{ EVIDENCE : locates
    PROCESSING_RUN ||--o{ GROUPING_REVISION : groups
    GROUPING_REVISION ||--o{ INVOICE_SNAPSHOT : contains
    INVOICE_SNAPSHOT ||--o{ INVOICE_FIELD : describes
    INVOICE_SNAPSHOT ||--o{ LINE_ITEM : lists
    INVOICE_FIELD ||--o{ FIELD_EVIDENCE : cites
    EVIDENCE ||--o{ FIELD_EVIDENCE : supports
    INVOICE_SNAPSHOT ||--o{ VALIDATION_FINDING : checks
    DOCUMENT ||--o{ SEARCH_CHUNK : indexes
    SEARCH_CHUNK ||--o{ CHUNK_EMBEDDING : embeds
    EMBEDDING_PROFILE ||--o{ CHUNK_EMBEDDING : defines
```

All tenant-owned rows carry `organization_id`, UUID primary IDs, and UTC `timestamptz` timestamps. In addition to primary keys, parent tables expose `UNIQUE (organization_id, id)` for composite foreign keys. Foreign keys include organization on both sides, including joins, comparisons, evidence, retries and corrections. This prevents cross-organization relationships even if an application check is missed. Tenant-independent `User` identity rows contain minimal identity data and are accessed through membership-aware services.

## Identity, admission, source and artifacts

| Entity | Important fields and constraints |
| --- | --- |
| Organization | ID, name, active policy version, suspended/deletion state. Never trust a client-supplied organization without membership lookup. |
| User / Membership | User: identity issuer+subject unique. Membership: organization/user unique, role, active/revoked timestamp. Role changes are audited; historical actions retain actor identity even after revocation. |
| OrganizationPolicyVersion | Append-only revision: limits, locale/date policy, currency/tax/rounding policy references, OCR languages, provider secret reference and permitted models, retention/hold policy. Secrets themselves are not stored here. Runs pin a policy version. |
| UploadBatch / UploadEntry | Tenant/actor/idempotency key, safe original name, advertised type/size, per-file outcome, staging object ID, multipart upload identifier/expiry, completion timestamp. A failed sibling never rolls back another entry. |
| StoredObject | Tenant/document, opaque bucket/key/version, SHA-256, byte length, media type, state (`staging`, `quarantined`, `sealed`, `purge_pending`, `purged`), malware verdict and scan version, retention class, hold flag. Unique object version; original names are display data, not paths. |
| Document | Original sealed object FK, uploader, content hash, media type, current effective run/grouping revision pointers, aggregate processing/review/index state, optimistic row version, deletion timestamp. No embedded file bytes. Hash index is tenant-scoped and non-unique so duplicate uploads remain independently auditable. |
| Artifact | Tenant/document/run/attempt/unit-result FKs, schema version, kind (`text_regions`, `ocr_tsv`, `rows`, `preview`, `manifest`, etc.), immutable stored object FK, checksum, byte size, coverage and transform metadata. Full text/rows/raster remain in object storage; DB stores bounded metadata and searchable chunks. |

Source object identity includes storage version, not just key. Completion seals a specific version after length/hash verification; parsers never read a mutable latest key. Application IAM cannot overwrite a sealed source/artifact version. Deletion may remove bytes under retention policy while keeping a non-sensitive tombstone; immutable does not mean retained forever.

## Runs, units, attempts, checkpoints and outbox

| Entity | Important fields and constraints |
| --- | --- |
| ProcessingRun | Document/source version, run number, parent run (optional), pipeline/contract/processor/model/prompt versions, policy version, requested scope, state, started/finished/cancelled timestamps, manifest generation and counters. `UNIQUE (organization_id, document_id, run_number)`. Run configuration and source never change; aggregate state may progress. |
| SourceUnit | Run/document, kind (`pdf_page`, `image_frame`, `sheet`, `csv`), 1-based ordinal, original page geometry/rotation or sheet name/visibility/dimensions/date epoch, probe artifact reference. Uniqueness on run/kind/ordinal; a valid zero-page/sheet input has an explicit empty manifest. |
| ProcessingUnit | Run/source unit/stage, logical range/cursor and input checksum, stage version, deterministic dedupe key, state/attempt count, prerequisite manifest generation. Unique `(organization_id, run_id, dedupe_key)`; dependency declarations are bounded references to manifests, not unbounded queue payloads. |
| UnitAttempt | Unit, monotonically increasing attempt number, opaque lease/fencing token, lease owner/expiry, started/ended timestamp, transport code, safe error code/retryability, request correlation ID, resource/usage counters. `UNIQUE (organization_id, unit_id, attempt_number)`; attempts never overwrite earlier errors. |
| UnitResult | Unit+attempt+output generation, immutable response envelope hash/artifact manifest, input checksum and coverage, outcome. One authoritative accepted result per unit generation. A DB claim/fencing check is required before insertion; expired/late attempt output cannot replace it. |
| UnitCheckpoint | Unit/stage and output generation, last verified logical row/chunk or page coverage, manifest hash, authoritative result reference and version. Mutable scheduling projection updated transactionally with immutable result insertion; no speculative progress counters. |
| StageManifest / StageGeneration | Run/stage/generation, sealed input-unit references/checksums, terminal counts, completeness and failure coverage, finalizer lease, output snapshot IDs. Unique run/stage/generation; sealing prevents a late response from altering already published extraction results. |
| OutboxEvent | Tenant, event ID/type, aggregate ID/version, bounded ID-only JSON payload, created/available/published timestamp and retry count. Insert in the same transaction as the business state change. Delivery is at least once. |
| IdempotencyRecord | Tenant/actor/route/key unique, canonical request hash, result/command reference, expiry. Same key+different request hash is a conflict. Store resource references rather than large sensitive response bodies. |
| ProviderInvocation | Tenant/run/unit/attempt, adapter/model/version, schema/prompt hash, input artifact hashes, provider request ID, token/request usage, timing/refusal/error and response artifact reference. Append-only; provider secret and document content excluded from logs/metrics. Billing values nullable with explicit actual/estimated provenance. |

BullMQ IDs are transport conveniences, not primary business IDs. An outbox dispatcher may publish twice; consumers claim/check the database unit state. A DB transaction commits accepted result, checkpoint, counters and downstream event together. Redis reconstruction reads pending DB work, not old queue event streams. Claims are short transactions; never hold a DB transaction open during Python/provider calls.

Failed-unit retry appends attempts to the existing run and produces a new sealed stage generation for changed outputs. Older grouping/extraction/search generations remain addressable. Full reprocess or changed source/pipeline/model creates another run. Cancellation invalidates outstanding leases. Activating a replacement run uses optimistic document version checking and an explicit correction-rebase review if accepted human edits exist; reprocessing never silently erases accepted corrections.

## Invoice grouping, immutable extraction and review

| Entity | Important fields and constraints |
| --- | --- |
| GroupingRevision | Run/stage generation, revision number, parent grouping, origin (`machine`, `reviewer`), actor/reason, completeness/boundary uncertainty, immutable membership manifest. A split/merge creates another revision. |
| InvoiceIdentity | Tenant/document, stable logical ID and creation grouping. Not invoice number uniqueness: real suppliers can reuse numbers and extraction may be wrong. Split/merge creates successor identities with `InvoiceLineage` links, rather than pretending identity never changed. |
| InvoiceSourceRegion | Grouping/invoice/source-unit/evidence-region references and order. Multiple invoices may use disjoint regions of one page; one invoice may link many pages/sheet ranges. Ambiguous shared regions are explicit and require review. |
| ExtractionSnapshot | Run/generation/grouping, immutable normalized extraction manifest and version provenance. Represents the complete machine output for that generation, including zero entities, failed coverage and unassigned regions. |
| InvoiceSnapshot | Invoice identity/extraction/grouping, revision ordinal, parent snapshot, origin (`machine`, `correction`, `rebase`), actor/reason, document type, schema version and review state at creation. `UNIQUE (organization_id, invoice_identity_id, revision_ordinal)`. Immutable values; active selection is a separate pointer. |
| InvoiceField | Snapshot, field path, raw value, normalized typed value, status, nullable advisory score, source (`extracted`, `policy`, `manual`), ambiguity/normalization notes. Unique snapshot+field path. Required schema fields exist even when normalized value is null. |
| LineItem | Snapshot, stable local line ID, order, source row references, typed description/quantity/unit price/discount/net/tax/gross fields via InvoiceField paths. Unique snapshot+line order; one row per item, not a giant JSON array. |
| InvoiceTaxComponent | Snapshot/line (optional), label/rate/base/amount fields and rule metadata. Supports multiple taxes; does not assume a single rate or tax-exclusive pricing. |
| CorrectionEvent | Parent/new snapshot IDs, actor, server timestamp, field/grouping patch, before/after value references, reason and request ID. Includes manual nulls. Append-only audit; manual values require reason and optional supporting evidence, not fabricated extraction evidence. |
| ReviewDecision | Snapshot/grouping, reviewer, action (`approve`, `needs_review`, `reject`, `acknowledge_duplicate`), reason and timestamp. Append-only decisions; current review projection derives from latest authorized decision. Approval never mutates original extraction. |
| InvoiceLineage | Previous/new invoice identities and grouping revision, relation (`split`, `merge`, `rebase`), actor/reason. Enables comparison/audit across regrouping. |

An immutable snapshot can have policy-derived fields, but those are visibly labeled; the original extracted candidate remains in the extraction manifest. Authoritative current fields come from the explicitly selected effective snapshot. Materialized typed invoice columns may accelerate querying but must carry the effective snapshot ID and be replaceable projections, never the only history.

Corrections use an expected snapshot/document revision. In one transaction: check membership/role and optimistic version, create new snapshot/fields plus correction event, advance effective pointer and append validation/index outbox events. Stale revisions return 409. Query responses include `validation_state`, `index_state`, effective snapshot and prior indexed snapshot; stale derived financial results are never presented as current. Full revision copying is initially simpler and more auditable than delta replay, at the cost of storage; source artifacts are referenced, not duplicated.

## Evidence contract

`Evidence` stores tenant/document/run/source-unit, immutable artifact ID+hash, evidence kind, quoted text/raw cell, offsets/addresses and optional coordinate/transform metadata. `FieldEvidence` is a many-to-many link with field path, support/contradiction role and ordinal; line-item and finding evidence use the same locator structure.

| Locator | Canonical representation / invariant |
| --- | --- |
| PDF page / image / TIFF frame | Page/frame ordinal is 1-based. Rectangle `[x0,y0,x1,y1]` is normalized 0..1 in the original displayed, oriented page with top-left origin; dimensions/rotation/crop and affine transform to OCR pixels are stored. PDF native bottom-left coordinates are converted once. Rectangles must be ordered/in bounds and refer to the correct page. |
| Text span | Artifact text ID+checksum and Unicode code-point offsets `[start,end)` into canonical UTF-8-decoded text; supplied quote must match. JS must convert code points rather than assume UTF-16 indexes equal Python indexes. Regions map text back to page geometry. |
| Spreadsheet | Sheet ordinal/name, 1-based row/column, A1 address/range, raw cell type/value, merged anchor/range, formula text where reader provides it, cached value and cache status. XLS formula text may be unavailable; mark that limitation rather than inventing it. |
| CSV | Logical record ordinal, column ordinal/header, dialect/encoding version and optional byte span when decoder can establish it. Physical line numbers are supplemental because quoted records can span lines. |

Confidence is nullable with source (`ocr`, `model`, `rule`, `human`) and score scale. Scores from different sources are not directly comparable. Status values distinguish `present`, `missing`, `unreadable`, `ambiguous`, `unsupported`, `conflicting`. A non-null `extracted` value requires at least one verified evidence link. Some cross-row requirements cannot be expressed as a simple SQL CHECK; transactional domain validation plus integration tests enforce them, with deferred triggers where justified.

## Decimal and date representation

- Money, prices, quantities, rates and deltas use `numeric(38,12)` initially (26 integer and 12 fractional digits); reject overflow or extra precision with a typed error/review instead of silent rounding. Canonical API JSON uses decimal strings. PostgreSQL/Prisma Decimal and the selected Node decimal library must round-trip exactly.
- Raw strings remain unchanged. Derived computations use high internal decimal precision and an explicit versioned rounding policy before final storage. Currency-specific minor units govern final money checks, not every intermediate price/quantity. Default proposed tolerance is one minor unit only when currency and policy are known; tax/discount order is separately specified.
- Unknown amounts are null, never zero. Totals/subtotals/taxes retain extracted values separately from computed expectations. No cross-currency aggregation without an explicit externally sourced exchange-rate policy, which is outside the initial scope.
- XLSX/XLS cached numeric values may already carry binary rounding; record that provenance and raw representations available from the reader. Do not claim original decimal precision can always be restored. Formula presence/cache age may be unknown; unknown trust prevents a verified-calculation claim based solely on a cached cell.
- Dates use PostgreSQL `date` for normalized invoice dates, raw source string and locale/ambiguity status; do not invent a time zone for a date-only field. Record workbook 1900/1904 epoch and special invalid serial handling. Event timestamps use UTC, rendered in user timezone.

## Validation, duplicates and comparison

| Entity | Important fields and constraints |
| --- | --- |
| ValidationRun / ValidationFinding | Snapshot/policy/rule version, outcome (`pass`, `fail`, `warning`, `not_evaluable`), operand field IDs, expected/observed/delta/tolerance decimal strings/numerics and evidence. Immutable findings are tied to the evaluated revision. |
| DuplicateCandidate | Tenant, ordered document/invoice pair, source snapshot IDs, method (`sha256`, `identity`, `text`), score/threshold version, evidence and explanation. Unique pair+method+input generation; no tenant-global unique invoice number or automatic destructive deduplication. |
| Comparison | Tenant/requester, left/right source documents and pinned snapshots/grouping, selected sheets/column mappings, policy version, state and completeness. Both sides must pass tenant authorization; deleted/stale inputs are explicitly reported. |
| ComparisonMatch / ComparisonFinding | Comparison ID, left/right invoice/line or spreadsheet row references, cardinality/group ID, match status/reason/score, field deltas and both-side evidence. Unique allocation within match policy prevents double-consuming a row; ambiguous alternatives are candidates, not confirmed allocation. |

Findings remain readable as historical results when effective revisions change but are marked stale in the current view. Refresh creates new validation/comparison result generations; a historical comparison never quietly repoints to a corrected value.

## Search projections

| Entity | Important fields and constraints |
| --- | --- |
| SearchGeneration | Tenant/document, source run/grouping/effective snapshot versions, state and coverage, projection policy version and activated timestamp. Publish only when expected chunks are committed; partial source coverage is labeled. |
| SearchChunk | Tenant/document/source-unit, generation, kind (`source_text`, `effective_invoice`), bounded text, offsets/evidence, language, `tsvector`, normalized invoice-number token and current/deleted state. Unique generation+logical chunk key. |
| EmbeddingProfile | Tenant policy/provider/model/revision, dimension, normalization/distance method and chunking version. Immutable profile; no model token stored. |
| ChunkEmbedding | Tenant/chunk/profile, vector, input text hash, generation/status. Unique chunk+profile; reject mismatched lengths or non-finite values. |
| SearchTask | Tenant/requester/query hash, mode/filters, query-embedding profile, ready/degraded/error state, expiry and generation watermark. Query text is sensitive: short retention and no metrics/log text. Results are reauthorized on every page. |

Use a dimensionless `vector` storage column plus a CHECK against the profile dimension, and dimension-specific expression indexes/partitions only for approved profiles, or migrate a fixed-dimension table once the first provider is selected. Cross-table dimension checks require application validation/trigger, not an invalid SQL CHECK subquery. Do not choose an embedding dimension without a model. Start with exact filtered search; HNSW expression indexes cast to the approved dimension and use the matching cosine operator class. Keep old profiles for immutable history but route current searches to one configured profile; re-embedding is an explicit generation switch.

Full-text and vector queries are parameterized in Node repositories. Index financial/date/status filters on effective relational columns; GIN on `tsvector`; btree tenant+document/source pointers and tenant+invoice number; vector indexes only after filtered recall tests. Source text may still contain a superseded value; snippets label it as source and do not masquerade as corrected fields.

## RLS, history and migration rules

1. Separate DB owner/migration role from Node application role. Enable and force RLS on tenant tables; application role is neither owner, superuser nor `BYPASSRLS`. Use `SET LOCAL` tenant context in a transaction, fail closed if missing, and test connection-pool reuse across tenants. Tenant scoping in repositories is still mandatory. Bootstrap membership/identity operations use narrowly scoped identity services, never an unrestricted public tenant query.
2. Use composite tenant foreign keys and checks for positive ordinals, normalized geometry, allowed status transitions and decimal bounds. Include unique idempotency/dedupe keys and attempt fencing semantics. Database write permissions/triggers reject ordinary UPDATE/DELETE on immutable extraction/evidence/correction/finding rows. Lifecycle projections alone are mutable.
3. A privileged, audited retention purge path may delete source data/history where policy requires it; it cannot rewrite extraction/correction values. Preserve only permitted minimal tombstones. Legal holds are a deployment/release gap: assess obligations before enabling deletion or automated retention. Deletion first revokes visibility and cancels outstanding work, then removes search/objects/history as policy permits. In-flight attempts must recheck deletion at commit.
4. Planned migrations: identity/tenant/RLS; object/admission/run/outbox; units/artifacts/evidence; invoice/history/financial models; validation/comparison; search extensions/indexes; operational retention. All DDL, extension enablement, SQL indexes, triggers and policies are versioned under `prisma/migrations/`. No production `db push` as migration strategy.
5. Prisma migration generation must preserve reviewed custom SQL. Create `vector` before vector tables; model unsupported DB types explicitly and keep raw SQL projections/casts within typed repositories. Test migration from empty DB and an earlier seeded schema, introspection drift, indexes and privileges.
6. For large indexes use deployment-aware migration steps (including any `CONCURRENTLY` operation outside a transaction where required), backfill bounded batches, then activate generation/constraints. Prefer forward fixes and documented restore over claiming all destructive DDL has a safe automatic rollback.
7. Retention/deletion, restore, outbox redelivery and corrected-index consistency require integration tests against real PostgreSQL/Redis/MinIO, not mocked repository assertions.

## Operational lifecycle implementation

Acceptance review forward migration `202612140004_artifact_attempt_history`
changes artifact uniqueness from one artifact per unit/kind to one per generated
attempt destination key. A mixed page can retain partial digital evidence and
later produce a complete OCR artifact. Current views/index/extraction use
`processing_units.result.artifactId`; historical outputs remain immutable and
accessible through authorized artifact/history references. Native OCR coverage
failures are persisted as failed units with retained artifacts and can yield a
partially-succeeded document without losing useful digital text.

Migrations `202612140001_operations`, `202612140002_retention_dependents` and
`202612140003_embedding_usage` implement the following additions:

| Entity / column | Persisted meaning |
| --- | --- |
| `DocumentDeletion` | Tenant/document/actor, constrained reason code, delayed durable maintenance job, pending/purging/purged/failed state, error and completion timestamp; document ID intentionally survives physical document removal |
| `RetentionPolicy` | One disabled-by-default policy per organization; ingest-age days and approving actor; bounded dispatcher scan |
| `ProcessingJob.redactedAt`, `ReconciliationJob.deletedAt` | Immediate denial of result/history visibility while erasure is pending; independent of review state |
| `ProviderUsageArchive` | Immutable content-free daily LLM accounting transferred before dependent call/history deletion; does not preserve prompts or responses |
| `EmbeddingUsage` | Tenant/job opaque ID, model/provider, input byte/token counts, reserved/charged decimal USD, terminal state/error; no query/document text, vectors or document FK; closed rows immutable |

`purge_document` is a tenant-bound security-definer function with a pinned search
path and narrowly granted application execute permission. It requires an approved,
due deletion ticket and a tombstoned source. The Node maintenance caller locks and
checks its current lease before the final transaction. Ordinary history writes
remain append-only; erasure is the explicit exception. The wrapper removes affected
comparison families and copied duplicate evidence in the correct dependency order.
Minimal tombstones/accounting need an organization/account retention policy before
production; account-wide erasure and legal-hold enforcement are not implemented.
