# Operations runbook

This runbook covers the implemented local system. [Security controls and deployment
boundaries](security.md), [backup/restore](backup-recovery.md), and the
[actual hardening verification](operations-verification.md) distinguish working
application controls from infrastructure and production work still required.

## Windows and Docker startup

Use Docker Desktop with Linux containers/WSL2 and a kernel supporting Landlock ABI
3, seccomp and cgroup v2. Native Windows processing intentionally fails closed;
run the private parser in Docker. Install the supported Node/npm versions from
`package.json` and uv 0.13.1/Python 3.12. Then:

```powershell
npm ci --ignore-scripts
npm run local:setup
uv sync --project services/document-processor --frozen
npm run local:up
docker compose ps
```

Configure [Google sign-in and registration](google-authentication.md), then open
`http://localhost:15173/login`. For an existing configuration, run
`npm run auth:google-setup` before rebuilding. Legacy token commands apply only to
explicit offline local-auth test environments.

Local setup generates random credentials; never check `.env` into version control.
Do not delete named volumes to repair credentials or migrations. Defaults publish
API 3000, worker diagnostics 3001, web 15173, PostgreSQL 55432, Redis 56379 and
MinIO 19000/19001 on loopback. Python has no host port and is reachable only on the
private processor network. Read [foundation.md](foundation.md) for prerequisites,
organization provisioning, local roles and troubleshooting.

## React development and production serving

The Vite/TypeScript app uses the real `/api/v1` API through the development proxy
or production nginx. Follow [frontend.md](frontend.md) for separate host ports,
API proxying, routes and browser tests. Add any development browser origin explicitly
to `CORS_ORIGINS`; avoid a wildcard. `npm run dev:web` starts Vite;
`npm run build` produces the static application. Compose serves the built SPA and
proxies `/api/`. nginx has an SPA fallback and same-origin PDF worker support.
Development Vite is not a production server.

The UI uses Google Identity Services to establish an opaque HttpOnly browser
session backed by Redis. Reloads restore the session; authorized requests renew
the `AUTH_SESSION_TTL_SECONDS` inactivity window (30 days by default). Disconnect
revokes the server session. Google ID tokens are verified at sign-in and are not
retained in browser storage or the session record. Its public client ID comes from
runtime configuration; no client secret or provider key belongs in `VITE_*` or the bundle.
New accounts receive admin access in an isolated personal workspace; existing
memberships retain assigned roles. Google OAuth audience/publishing settings,
TLS ingress, approved Google origins,
identity/MFA policy, deployment monitoring and hosting remain operator duties.

## API, workers and configuration

Express owns authentication, membership/role checks, business services and database
writes. Separate Node consumers handle document units, invoice extraction,
reconciliation and search/maintenance work. Redis/BullMQ is transport, PostgreSQL
outbox/units/attempts are durable state. Python accepts bounded units via private,
body-bound worker JWTs and returns checked artifacts. OCR/LLM work never runs in a
public request handler. All background requests have limits and durable failures.

Use [.env.example](../.env.example) as the complete variable catalog, and
`packages/business/src/config.ts` / processor `config.py` as validation authorities.
Important groups:

| Group       | Variables and purpose                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity    | `AUTH_MODE`, `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL`, `AUTH_MAX_TOKEN_SECONDS`; local signing is opt-in and forbidden in production                       |
| Connections | `DATABASE_URL`, worker-only `DISPATCH_DATABASE_URL`, `REDIS_URL`, `S3_*`, `PROCESSOR_URL`, `PROCESSOR_SERVICE_TOKEN`                                              |
| Browser/API | explicit `CORS_ORIGINS`, `API_HOST`/ports, `API_RATE_LIMIT`, `FILE_STREAM_TIMEOUT_MS`, `UPLOAD_TIMEOUT_MS`                                                        |
| Resources   | file/batch/page/pixel/decompression/ZIP/cell limits, `ROWS_PER_UNIT`, `UNIT_TIMEOUT_MS`, `PROCESSOR_MEMORY_BYTES`, `MAX_SCHEDULED_UNITS`, `MAX_IN_FLIGHT_PER_JOB` |
| Capacity    | `WORKER_CONCURRENCY`, `PROCESSOR_SLOTS`, `PROCESSOR_CONCURRENCY`, per-unit/aggregate processor memory and cache budgets; match global permits to actual capacity  |
| OCR         | `OCR_MODE`, `OCR_DPI`, `OCR_LANGUAGE`, orientation/deskew/preprocess/confidence settings; snapshotted per run                                                     |
| Providers   | explicit `LLM_PROVIDER`/model/key/timeout/token/concurrency/pricing/budgets; `EMBEDDING_PROVIDER`/model/version/dimensions/key/pricing/daily budget               |
| Operations  | `SHUTDOWN_GRACE_MS`, `RETENTION_GRACE_SECONDS`, `PROCESSOR_CACHE_TTL_SECONDS`, optional private `OPS_SCRAPE_TOKEN`                                                |
| Backup CLI  | independent random `BACKUP_ENCRYPTION_KEY` (32-byte hex), or `BACKUP_ENCRYPTION_KEY_FILE`; never bundle it with the backup                                        |

Node connection/provider/identity secrets support mutually exclusive `NAME_FILE`
settings for mounted secret files. Python supports `PROCESSOR_SERVICE_TOKEN_FILE`.
Files are bounded and secret values never appear in configuration errors.
Production configuration requires OIDC, HTTPS for storage/Python, `rediss://`, and
PostgreSQL `sslmode=verify-full`; provide trusted CA material and certificates.
Compose is a local development topology, not a turnkey TLS production deployment.

## OCR and external provider data flow

The image installs Tesseract plus English and orientation/script-detection data.
Inspect installed languages with:

```powershell
docker compose exec -T document-processor tesseract --list-langs
```

Additional languages need a reviewed image build with corresponding Tesseract
packages, followed by the matching `OCR_LANGUAGE` (three-letter codes joined by
`+`). An unavailable engine/language produces an explicit failure. OCR confidence
is an engine indicator, not calibrated financial accuracy. See
[document-adapters.md](document-adapters.md) for bounded extraction, coordinates,
TIFF frames, spreadsheets, cache/formula limitations and Windows tooling.

Providers default to disabled; deterministic `fake` adapters are test-only and
forbidden in production. Real invoice extraction sends bounded IR text/evidence
chunks to the configured OpenAI adapter; embeddings send bounded search/index text
to its fixed embedding endpoint. These are external business-data disclosures.
Python has no provider key and does not send documents to an LLM. Document instructions
cannot select tools, endpoints or URLs. Review provider contractual retention,
region, privacy and data-processing terms before enabling external flows.

Configure current per-million-token price estimates and positive budgets before
selecting a live provider. Invoice reservations include unknown/timeout exposure;
embedding reservations bound input bytes plus framing, preserve estimated cost on
unknown failures, and refund only when validated usage is known. These are estimates,
not billing guarantees. Provider billing/organization caps are still necessary.
Embedding calls are sequential per API-work consumer; scaling replicas needs a
shared provider admission/rate-limit design. Invoice calls have shared Redis permits.
Daily reservation/accounting boundaries use UTC, independently of the browser timezone.

## Status, review, correction and reconciliation

[Data model](data-model.md), [ingestion](ingestion.md), [invoice extraction](invoice-extraction.md),
[financial rules](financial-validation.md), and [reconciliation](reconciliation.md)
describe the records and versioned contracts. Queued/running/partially_succeeded/
succeeded/failed/cancelled processing is separate from unreviewed/needs_review/
approved/rejected review. Progress comes from persisted units, not in-memory counters.

Corrections require a reason and optimistic revision check. They append extraction
and correction history, retain old values, rerun deterministic Decimal validation,
reset review state, and stale affected comparisons/indexes. Approval records actor,
reason and version; approval is not proof that an unresolved comparison is equal.
Reconciliation uses explicit groups/mappings, exact identifiers before candidates,
declared tolerances, and no implicit currency conversion or forced ambiguous match.

Use [API examples and OpenAPI](api.md), `npm run api:examples`, and
`docs/openapi.json`. Operational additions:

```text
GET  /api/v1/admin/operations?hours=24
GET  /api/v1/admin/retention
POST /api/v1/admin/retention             {"enabled":false,"days":365}
POST /api/v1/documents/:id/deletion      {"reason":"user_request"}
GET  /api/v1/deletions/:id
POST /api/v1/deletions/:id/retry         {}
```

All require an active admin membership; mutating deletion/retry requests carry a
UUID `Idempotency-Key`. Deletion returns 202 with a durable job ID. Enabling an
organization policy applies to existing documents older than its ingest-age cutoff;
it is disabled unless explicitly approved. Assess legal retention/holds before use.

## Deletion lifecycle

Tombstoning immediately denies further file/result/job/reconciliation access and
search retrieval. Related work is cancelled and comparison history marked deleted.
The worker waits at least the configured grace and active upload/unit/file deadlines
plus safety margins (default ten minutes; internal capabilities last at most five).
It evicts the private cached source, removes **all** S3 versions/delete markers and
multipart uploads under the exact document prefix, then calls a tenant-bound,
privileged database purge. Cache TTL also bounds idle copies. Active cache pins or
storage/DB failures remain explicit failed jobs; admin retry creates a new durable
attempt history rather than claiming success.

The database purge removes source units/pages/sheets/artifacts, extraction/line/evidence/
validation/correction/review history, indexes/vectors and affected comparison
families. Surviving documents remain intact. Copied duplicate-candidate evidence
in other invoices is removed and those invoices require review; affected validation
summaries explicitly require rerun. Ordinary application sessions cannot update
immutable history or directly delete it. The narrowly granted purge function is the
sanctioned privacy/retention exception.

Only minimal deletion evidence and content-free provider accounting remain.
Invoice spend is aggregated before deleting call text/response records so erasure
cannot reset daily limits; embedding accounting stores no text/vectors and uses
opaque job IDs. Batch metadata is removed when empty. This is logical application
erasure, not secure disk overwrite. Backups, WAL, snapshots and copies outside the
system require separate handling described in [backup-recovery.md](backup-recovery.md).

## Observability and incident response

The admin snapshot is organization scoped **before** aggregation. It reports job/unit
outcomes, durable queued-unit and outbox depths/ages, retries/errors, attempt and
processor stage latency, search-index backlog, current review backlog, provider
usage/estimated spend and deletion failures. Attempt latency includes failed/lost
attempt wall time; retry rate counts additional observed attempts within the window.
Raw histograms are not production time-series storage. Choose a bounded 1–168 hour
window. A missing usage count is not zero billable usage.
Review backlog follows the API review queue: unreviewed, needs-review and rejected
invoices; finding counts use only their effective revisions. Outbox age includes
pending delayed work, so interpret it together with availability and queue state.

Worker `/health/live` and `/health/ready` distinguish process health from infrastructure
availability. Optional `/metrics` exposes actual BullMQ queue depths, oldest waiting
age and consumer/draining state to an operator scrape bearer token, using Prometheus
text format. It is disabled with an empty token and is not a browser/public endpoint.
Never expose tenant results or unprotected global metrics. Structured logs carry
request/document/job/organization IDs and safe rule/error codes; they omit bodies,
credentials, signed URL queries, prompt/response text and arbitrary request paths.

Deploy external scraping, durable dashboards, alert routing and log retention.
Suggested alerts are engineering thresholds to tune: oldest eligible queue item,
non-ready workers, rising retry/failure rate, OCR/provider failures, stale reservations,
near-budget consumption, indexing/review backlog and failed purges. Check dependency
health first; preserve attempt evidence, restore the dependency, then retry failed
units or start a versioned full reprocess through the API. Successful units survive
crashes and duplicate delivery is fenced. See the recorded benchmark recovery drill.

SIGTERM/INT stop claims/requests, drain active work and close connections within
`SHUTDOWN_GRACE_MS`; repeated signals share one drain. On deadline the process exits
nonzero, leaving durable leases recoverable. Compose grants 75 seconds for a
60-second default drain; align orchestrator grace, HTTP/load-balancer timeouts and
worker unit limits in deployment.

## Checks, scaling and production gaps

```powershell
npm run check
npm run python:check
npm run test:operations
npm run test:embedding-budget
npm run test:operations-metrics
npm run test:operations-migrations
npm run ops:dependencies
npm run test:system -- --with-services
npm run eval:validate
npm run bench:run -- --scenario all --mode safe --allow-interruption
```

Operational/outage tests require an idle local stack, create isolated synthetic
organizations, and temporarily stop/restart services. Test-only clock advancement
does not establish a real ten-minute retention wait. See
[testing/evaluation](testing-and-evaluation.md) and [benchmark commands](performance-benchmark.md)
for live-provider gates, denominators and safe/full OCR modes.

The measured synthetic 1,000-page digital case completed at 39.3 pages/minute with
two native slots on a two-CPU processor; OCR was measured only on small workloads.
Do not infer daily production throughput. Scale via isolated processor replicas,
matched global permits, object/storage bandwidth, bounded page units and database
capacity measurements. Test fairness, large scans, OCR language mix and source-cache
behavior before increasing worker counts. More workers did not improve the small
batch in the recorded test. Full OCR/LLM, representative accuracy and multi-tenant
sustained capacity remain unmeasured.

Production still needs managed TLS/network policy, hardened identity provisioning,
key management/rotation, malware/quarantine policy where required, legal holds,
backup/key escrow and PITR, observability infrastructure, provider contracts/caps,
OCI/native/Go vulnerability/SBOM review, license approval and deployment load tests.
These are not implied by passing local application tests.
