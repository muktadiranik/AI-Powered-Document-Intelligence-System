# REST API v1

Acceptance review updates: current indexes retain both original source text and
effective invoice-field chunks. Search results label original-source snippets and
do not attach current financial values to them; financial filters select invoice
chunks. Reindex existing documents to acquire this projection. Unit DTOs expose
progress/evidence/failure fields without orchestration lease tokens or output keys.
Mixed OCR failures retain digital artifacts but report incomplete units/partial
documents; current previews choose the latest committed attempt artifact, while
authorized historical artifact IDs remain readable.

The [React workspace](frontend.md) consumes these routes. Frontend support adds server-side
document/invoice filters, scoped evidence lookup, `/documents/:id/sheets`, sheet/row preview
lookup, bounded reconciliation-result pagination and audited unresolved-result dispositions at
`/reconciliations/:id/results/:resultId/reviews`. The original-file endpoint supports one
authorized byte range (`206`, `Content-Range`, `Accept-Ranges: bytes`); invalid/multi-ranges
return `416`. Originals remain attachment-only, immutable and `private, no-store`.

All public business routes use `/api/v1`. The generated [OpenAPI 3.1 document](openapi.json) is also served at `GET /api/v1/openapi.json`. Run `npm run api:export` after changing the operation registry or shared schemas. The registry drives runtime request/response validation; malformed application output becomes `500 INVALID_RESPONSE`, without returning that output. Streaming originals are validated through authorized immutable metadata and HTTP headers instead of a JSON schema.

## Start and authenticate

Google sign-in is the default. Follow [Google authentication](google-authentication.md)
and open `/login`. Public routes are `GET /auth/config`,
`POST /auth/google/challenge` and `POST /auth/google/session` under `/api/v1`.
The browser exchanges a one-use nonce-bound Google credential for a remembered
HttpOnly application-session cookie. Current organization membership is checked
on every request. New Google accounts register into isolated personal workspaces
with admin access; they cannot select roles or enroll into another organization.
`GET /auth/session` restores/renews the session; `POST /auth/session/logout` revokes
it. Cookie-authenticated writes require `X-CSRF-Token` and an allowed Origin.
`AUTH_SESSION_TTL_SECONDS` controls the rolling inactivity timeout (default 30 days).
Explicit bearer clients still use their original token validity/age policy.

### Offline local-auth request examples

The commands below require an explicit separate local-auth test environment.

Follow [local development](foundation.md) for Docker Desktop, generated local credentials and OCR prerequisites. From the repository root:

```powershell
npm ci --ignore-scripts
npm run generate
npm run local:setup -- --local-auth
npm run local:up
npm run local:token -- reviewer
# Runnable, real API requests, including an optional upload:
npm run api:examples
npm run api:examples -- tests/fixtures/digital-invoice.pdf
```

These offline examples mint a local development bearer token in memory. Never commit tokens or use local signing in production. Normal Google mode rejects local tokens; generic OIDC remains an explicitly configured alternative. Bearer tokens are sent in `Authorization`, never URLs or cookies. Google browser sessions separately use an opaque HttpOnly cookie and Redis store. `viewer` can read/search; `reviewer` and `admin` can upload, correct, review, reprocess, reconcile and reindex. Membership revocation is checked on requests. An optional `X-Organization-Id` selects an organization only after membership authorization; every business query also uses tenant predicates and transaction-local PostgreSQL RLS.

### Local access-token routes

- `GET /api/v1/auth/access-token`: public availability, allowed local roles and expiry seconds; never credentials.
- `POST /api/v1/auth/access-token`: JSON `{ "accessCode": "<your separate local code>", "role": "reviewer" }`; the role defaults to reviewer. Returns `accessToken`, `tokenType: "Bearer"`, `expiresIn`, `expiresAt` and the current database-backed `identity`.

This exchange requires development/test mode, `AUTH_MODE=local`, explicit local auth
and a separate `LOCAL_TOKEN_ACCESS_CODE` of 32–256 characters. New local setup
generates it; `npm run local:access-code` adds it to older `.env` files without
changing existing credentials. The API receives the code; the worker and frontend
bundle do not. `LOCAL_TOKEN_ACCESS_CODE_FILE` is supported for host secret-file
configuration. Production/OIDC or an absent code return disabled availability and
404 on exchange. Wrong codes return 401; invalid roles/extra fields return 400;
ten failed requests per minute per API client IP are allowed before 429. The limiter
is process-local and intended only for this local developer flow.

Responses are no-store; current membership is checked before returning a signed
token. The access code grants access to all three seeded local users, including
admin, so do not publish it or reuse the signing secret. The browser route is
`/access-token`; it connects directly and does not persist tokens or access codes.

## Resources and workflows

| Resource               | Operations                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Uploads                | `POST/GET /upload-batches`, `GET /upload-batches/{id}`, `PUT /documents/{id}/content`                                                                       |
| Documents              | `GET /documents`, `GET /documents/{id}`, `GET /documents/{id}/runs`, `POST /documents/{id}/reprocess`                                                       |
| Originals and previews | `GET /documents/{id}/original`, `GET /documents/{id}/previews`, `GET /previews/{artifactId}`, `GET /artifacts/{id}`                                         |
| Jobs                   | `GET /jobs`, `GET /jobs/{id}`, `/progress`, `/units`, `/attempts`, `/errors`; `POST /jobs/{id}/cancel`, `/retry-failed`, `/units/{unitId}/retry`            |
| Invoice extraction     | `POST /documents/{id}/invoice-extractions`; `GET /invoice-extractions/{id}`, `/invoices`; `POST /invoice-extractions/{id}/cancel`                           |
| Invoice review         | `GET /invoices`, `/documents/{id}/invoices`, `/invoices/{id}`, `/invoices/{id}/versions`; `GET/POST /invoices/{id}/corrections`, `/invoices/{id}/reviews`   |
| Version evidence       | `GET /extraction-versions/{id}`, `/line-items`, `/evidence`, `/findings`                                                                                    |
| Reconciliation         | `POST/GET /comparison-profiles`, `POST/GET /reconciliations`, `GET /reconciliations/{id}`, `/results`, `/history`; `POST /reconciliations/{id}/recalculate` |
| Search                 | `POST /search`; `GET /documents/{id}/index`; `POST /documents/{id}/reindex`                                                                                 |

Upload is a two-step batch manifest plus streamed individual file bodies, preserving independent outcomes. Original responses stream from the sealed object version, with `Content-Disposition: attachment`, `nosniff`, an integrity ETag and private `no-store`. Range downloads currently return `416 RANGE_UNSUPPORTED`; full downloads stream without buffering the file in Express. Preview endpoints expose validated **extracted text/coordinate and spreadsheet-cell previews**, one existing bounded unit at a time. They do not generate raster thumbnails in public handlers. The original remains available separately.

Asynchronous commands return `202`, durable `id`, `jobId`, `processingJobId` or `queryJobId`, and a `Location` pointing to the processing-job resource. Reconciliation has its own immutable logical ID and a processing wrapper ID. Poll its logical resource for results/staleness. No OCR, LLM extraction or embedding call runs in a public handler. Cancellation/retry of processing units applies to the current document ingestion run; invoice extraction has its dedicated cancellation route. A full versioned extraction uses a new invoice-extraction request against a source run.

Invoice extraction start returns the shared `publicJobSchema` acknowledgement:
`id`, `status`, `kind`, and nullable `errorCode`. This response need not contain
`progress`; the UI follows its ID with `GET /jobs/{id}` and validates the full
persisted progress separately. Do not validate an asynchronous start using the
progress-detail schema. A malformed successful response still fails runtime
validation, with its `X-Request-Id` retained for diagnosis and no payload disclosure.

Most lists accept `limit=1..100` (default 20), `after=<last UUID>` and return `{items,nextCursor}` in UUID ascending order. Version and line ordinals are explicit fields; UUID ordering is not chronological ordering. Unit pagination retains its existing `unitKey` cursor and 50-item window. Document runs use descending run-version cursors (`after=<last runVersion>`, default 50, maximum 100), with `nextCursor`. Invoice-extraction snapshots retain their existing array response, 20 items with `after=<last UUID>` and `X-Next-Cursor`. Their nested line/evidence/finding previews are capped at 100 each, with explicit links to exhaustive paginated version resources. Comparison profiles retain an array (default 100), support UUID `after`/`limit` and expose `X-Next-Cursor`. Reconciliation results use 50-item UUID windows with `nextCursor`; invalidation details in a status response are bounded to 100. These existing response shapes are retained for current clients; the complete reconciliation family has its own paginated history endpoint.

Create commands in OpenAPI declare `Idempotency-Key` as a UUID. Corrections and document retry also accept it for replay protection. Exact correction/review/reindex replay returns the original durable receipt; conflicting input returns `409 IDEMPOTENCY_CONFLICT`. Retry replay does not reset an already retried unit. Immutable profile name/version/hash is its natural idempotency identity. Cancellation is state-idempotent.

## Corrections and review

Read `/invoices/{id}` for `revision`, the strong revision ETag, and `currentVersion.id`. Submit a correction with `fromVersionId`, optional `expectedRevision`, reason, fields/line items and evidence IDs from that version. Alternatively send `If-Match: "2"` for revision 2. A stale source version or revision returns `409 VERSION_CONFLICT`; conflicting header/body revisions return `400 CONFLICTING_PRECONDITION`. `fromVersionId` remains mandatory for clients predating the numeric revision check. Money/quantity values are decimal strings; null corrections require an unavailable reason. Existing evidence remains required even when a reviewer withdraws a value.

The transaction locks the invoice, appends a complete new immutable extraction version, copies unchanged evidence/line items, and appends an immutable correction containing actor, server timestamp, reason and explicit old/new values. It advances the effective version/revision, resets review to `needs_review`, reruns deterministic financial validation, invalidates dependent reconciliations and deletes active search generations from retrieval atomically. No machine observation is overwritten. Invoice review is a separate audited decision: `versionId`, `expectedRevision`, `decision` (`approved`, `rejected`, `needs_review`) and reason. A review also increments revision. It does not change processing/extraction status or repair financial values. Unresolved findings remain visible after approval.

## Search behavior

```json
{
  "query": "supplier invoice",
  "mode": "hybrid",
  "limit": 20,
  "filters": {
    "invoiceNumber": "INV-0001",
    "supplier": "Example",
    "currency": "USD",
    "amountMin": "100.00",
    "amountMax": "110.00",
    "processingStatus": "succeeded",
    "reviewStatus": "needs_review"
  }
}
```

Additional filters: `documentId`, `customer`, `dateFrom`, `dateTo`. Invoice number is case-insensitive exact matching; party filters are case-insensitive literal substring searches. Date bounds are inclusive ISO dates; missing dates do not match a date range. Currency/amount filters never convert currencies; null values do not match numeric bounds. Filters and tenant/current-generation/effective-version authorization are applied in a materialized eligible relation **before** ranking. Keyword retrieval uses PostgreSQL `simple` FTS with `websearch_to_tsquery` and `ts_rank_cd`; semantic retrieval uses exact cosine distance in pgvector; hybrid uses reciprocal-rank fusion with constant 60. Similarity is retrieval relevance, not financial verification.

Index source references are compact, bounded evidence samples with links to the full version evidence endpoint; raw units retain page/sheet and row-range provenance rather than falsely attributing an entire chunk to its first cell. Results include plain untrusted snippets (render as text), document/invoice/version IDs, decimal totals, page/sheet/cell or artifact/evidence references, and embedding model metadata where vectors participated. Index state exposes source generation, indexing failure, embedding profile and embedding availability. A document with current invoices indexes only its effective structured invoice observations and line items, so corrected-away values from the original PDF cannot reappear as current financial hits. Documents without eligible invoices index current successful IR artifacts. Rich source content remains available through previews/evidence/originals. Superseded source runs/versions never enter current search. One bad page does not exclude successful page artifacts.

`EMBEDDING_PROVIDER=disabled` is the safe default: keyword works, hybrid explicitly reports `effectiveMode:keyword` and fallback reason; semantic returns `503 EMBEDDINGS_UNAVAILABLE`. With embeddings enabled, an uncached query schedules a durable worker embedding job. Semantic returns `202` with `queryJobId`; hybrid returns available keyword results and the pending job ID. Poll, then repeat the query. Query cache is scoped to organization/model/version and expires after an hour. Provider failures retain keyword chunks and expose embedding failure; failed query jobs make semantic unavailable and hybrid fall back. Retry/expired cache or a new query can schedule fresh work; reindex refreshes document embeddings.

Search uses signed five-minute keyset cursors (`score DESC, id ASC`), bound to organization, query, filters, mode, profile and index epoch. Tampering returns `400 INVALID_CURSOR`; a correction, review, reprocessing or refresh during pagination returns `409 STALE_CURSOR`; restart without a cursor. This avoids quietly combining generations across pages. Explicit keyword fallback can have different rankings, requiring a fresh cursor when effective mode changes.

Indexing processes one checksum-verified IR artifact at a time, splits at 4,000 UTF-8 bytes, caps `SEARCH_MAX_CHUNKS` (default 2,000) and provider batches (16). A limit failure is visible and retriable after configuration adjustment; no truncated index is labeled complete. Workers use leases, three bounded attempts, backoff and fenced commits. A crashed worker's unfinished durable dispatch is reclaimed. Exact vector search intentionally avoids ANN recall assumptions; performance on large organizations remains to be measured. Increase chunk budgets deliberately; small fixture results are not a 1,000-page benchmark.

For real embeddings set provider `openai`, API key, model, explicit model-version identifier and dimensions (8..2,000), then reindex documents. Changing dimensions requires a new model-version identifier. The adapter sends plain data to the fixed official HTTPS endpoint, without tools or document-controlled URLs; it validates response size, vector dimensions, finiteness and nonzero cosine vectors. API-key/model credentials are worker configuration, never contract payloads. Configure provider-side spending controls; this stage does not implement a monetary embedding ledger or assert costs. The fake provider is development/test-only and has no measured semantic quality.

## Errors, limits and verification

All JSON errors use `{error:{code,message,requestId}}`. Authentication errors are `401`; insufficient role/membership is `403`; unauthorized resource IDs return `404`; stale revisions/keys/cursors return `409`. JSON is limited to 32 KiB, reconciliation creation to 128 KiB; uploads retain signature/byte/resource limits from [ingestion](ingestion.md). Explicit CORS origins, Helmet, secure token checks, rate limits and escaped JSON apply. External dependency or validation failures never return stack traces, credentials or lease tokens.

```powershell
npm run check
docker compose -f compose.yaml -f infra/compose.api-tests.yaml up -d --no-deps --wait api worker
npm run test:api
docker compose up -d --no-deps --wait api worker
```

The API suite uses Supertest against the real app, PostgreSQL, object storage and real background workers. It temporarily pauses/unpauses the local worker for a clearly labeled failed-unit fixture. See [API verification](api-verification.md) for actual outcomes and remaining measurement gaps. No Python dependencies or package versions were changed in this stage.

Official references verified on 2026-12-13: [Prisma extensions/custom SQL](https://www.prisma.io/docs/postgres/database/postgres-extensions) confirms vector types still need custom migrations/raw SQL; [pgvector filtering/exact search](https://github.com/pgvector/pgvector#filtering); [PostgreSQL 17 FTS](https://www.postgresql.org/docs/17/textsearch-controls.html); [OpenAI embeddings](https://developers.openai.com/api/docs/guides/embeddings). The repository retains its already tested PostgreSQL 17/Prisma 7 baseline. No upgrade to a newly released database major is required for these APIs.
