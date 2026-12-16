# Foundation development and operation

> Current authentication defaults to invitation-only Google sign-in. Follow
> [Google configuration](google-authentication.md) and the current README. The local
> bearer/access-code examples below apply only to an explicitly selected offline
> test environment (`npm run local:setup -- --local-auth`), not normal Google mode.

This implementation covers the infrastructure, initial persistence and application
boundaries. It is not the complete document-processing pipeline. Actual checks are
recorded separately in [foundation verification](foundation-verification.md).

Uploads and bounded processing now extend this baseline; see the current
[ingestion guide](ingestion.md) and [executed verification](ingestion-verification.md).

## Windows prerequisites

Use PowerShell from the repository root, Node.js 24 LTS with npm 11, Python 3.12 and
uv 0.13.1 for host Python checks. Node 26 is also admitted by the manifests; the
Docker runtime is pinned to the Node 24 image digest. Enable WSL2/Linux containers
in Docker Desktop. Docker must be running and your account must have permission
to use its Linux engine. Leave sufficient disk space for dependency caches, Go
compilation, images and volumes. Linux container builds do not require a Windows
C/C++ compiler or Go installation.

```powershell
node --version
npm --version
python --version
uv --version
docker version
npm ci --ignore-scripts
npm run generate
npm run local:setup
docker compose config --quiet
npm run local:up
```

If the first build exceeds the startup wait, inspect `docker compose ps` and build
logs, then rerun startup. Build time is separate from readiness wait. No setup
command resets a database. PostgreSQL initialization creates separate owner,
application and dispatcher roles only on an empty volume. Changing passwords in
`.env` does not change credentials in an existing volume: rotate them explicitly
using the owner before updating clients, or restore a preserved development backup.

All published ports bind to `127.0.0.1`: web 15173, API 3000, worker health 3001,
PostgreSQL 55432, Redis 56379 and MinIO 19000/19001. The processor is private to
the container network and has no host port. These host ports
are development conveniences, not a production topology. Host ports are configurable
through `WEB_PORT`, `API_PORT`, `WORKER_PORT`, `POSTGRES_PORT`,
`REDIS_PORT`, `MINIO_PORT` and `MINIO_CONSOLE_PORT`. Container service ports remain
unchanged. If changing a port after setup, update its corresponding host URL in
`.env` and `CORS_ORIGINS` as applicable. Resolve port conflicts
explicitly in Compose and host URLs before starting; do not stop unrelated apps.

## Authentication and roles

The local seed creates an organization and viewer, reviewer and admin memberships.
It creates no business documents or extraction results. Local bearer tokens are
short-lived signed JWTs; roles come from current PostgreSQL membership, not JWT
role claims, request bodies or headers. Requests may provide an organization ID
only if the verified subject has active membership in that organization.

```powershell
# Token only; paste into the UI. Use viewer or admin to exercise other roles.
npm run --silent local:token -- reviewer
# Or call the API without writing a token to a file:
$localToken = npm run --silent local:token -- reviewer
Invoke-RestMethod http://localhost:3000/api/v1/me -Headers @{Authorization="Bearer $localToken"}
```

Local organization ID: `22222222-2222-4222-8222-222222222222`. The frontend currently
targets this local organization. The API also supports explicit
`X-Organization-Id` selection with membership verification.

| Role     | Foundation permissions                                           |
| -------- | ---------------------------------------------------------------- |
| viewer   | Read identity, tenant documents and tenant job results           |
| reviewer | Viewer permissions plus request an infrastructure diagnostic job |
| admin    | Reviewer permissions plus read `/api/v1/admin/foundation`        |

Local authentication requires `AUTH_MODE=local`, `LOCAL_AUTH_ENABLED=true`, a
32-character minimum signing secret and a development/test environment. Production
startup rejects local mode. The development-only `/access-token` page exchanges a
separate `LOCAL_TOKEN_ACCESS_CODE` through `POST /api/v1/auth/access-token`.
New setups generate it automatically; existing setups can run
`npm run local:access-code`, then rebuild/restart the API. The code is never the
JWT signing secret. It grants access to the seeded local viewer/reviewer/admin
users, and must be kept private. Missing configuration, OIDC and production disable
issuance. Failed exchanges are rate limited, responses are no-store, and current
membership is checked before a token is returned. This is not a production login.
Browser
tokens stay in memory, are cleared on reload and are never put in localStorage or
bundled into Vite output. Do not use `VITE_` variables for secrets.

For an external OIDC access token configure `AUTH_MODE=oidc`, HTTPS `OIDC_ISSUER`
and `OIDC_JWKS_URL`, and the correct `OIDC_AUDIENCE`. The API verifies signature,
issuer, audience, expiry and an RS256/ES256 algorithm allowlist. Pre-provision the
matching `(issuer, subject)` user and membership through a trusted owner/admin
workflow; automatic identity onboarding and interactive OIDC browser login are
not implemented. The UI's local-token form is a development interface. This
foundation uses bearer tokens rather than the planned backend cookie session;
the later interactive OIDC flow must implement PKCE/session/CSRF requirements.

The private Python capabilities endpoint requires a separate random service bearer
credential. It receives no DB, Redis, storage-root or LLM credentials. Per-unit
scoped worker JWTs/mTLS, storage capabilities and processing endpoints are future
pipeline work; no untrusted document processing is exposed in this foundation.

## Environment configuration

`.env.example` contains names and non-secret defaults only. `npm run local:setup`
creates a new ignored `.env` with random independent credentials and host URLs,
and refuses to overwrite an existing file. Protect that local file with your OS
account permissions. Do not paste rendered Compose configuration or token output
into logs or issues; Compose interpolation includes local secrets.

| Variables                                                                 | Purpose                                                                                |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                            | Restricted application connection for API/worker and host development                  |
| `MIGRATION_DATABASE_URL`                                                  | Owner-only migration/seed connection; absent from API, worker and Python containers    |
| `DISPATCH_DATABASE_URL`                                                   | Worker-only role allowed to discover outbox IDs across tenants                         |
| `APP_DB_PASSWORD`, `DISPATCH_DB_PASSWORD`, `POSTGRES_PASSWORD`            | Local role initialization and Compose internal URL construction                        |
| `REDIS_URL`, `REDIS_PASSWORD`                                             | Authenticated durable transport with AOF and `noeviction`                              |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Restricted backend storage adapter; bucket must have versioning enabled                |
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`                                  | Storage initialization/console only; absent from API and worker                        |
| `AUTH_MODE`, `LOCAL_AUTH_ENABLED`, `LOCAL_AUTH_SECRET`, `OIDC_*`          | Explicit local or OIDC access-token verification                                       |
| `LOCAL_TOKEN_ACCESS_CODE` (or `_FILE`)                                    | Separate 32–256 character local issuing credential; API only, never frontend or worker |
| `CORS_ORIGINS`                                                            | Comma-separated exact origins, no wildcard/path; bearer requests do not use cookies    |
| `PROCESSOR_URL`, `PROCESSOR_SERVICE_TOKEN`                                | Worker-to-private-processor connection                                                 |
| `READINESS_TIMEOUT_MS`, `WORKER_CONCURRENCY`, `LOG_LEVEL`                 | Validated bounds and operational verbosity                                             |

Compose explicitly passes only the variables each service needs; it does not
inject the entire `.env`. API and worker never receive owner/root storage secrets.
Production mode requires HTTPS for storage/processor connections. Compose is
deliberately development-only; TLS termination, distributed IAM and production
OIDC/session setup remain deployment work.

## Persistence, search types and dispatch

`prisma/schema.prisma` defines 24 models covering organizations, users/memberships
and roles; batches/documents; jobs/units/attempts; source pages/sheets/artifacts;
invoices/extraction versions/lines/evidence; findings/corrections/audit;
reconciliation; search profiles/chunks/embeddings; and outbox dispatch records.
The richer future grouping/generation/retention model remains in the planning docs.

Three committed migrations create the extension/schema, RLS and append-only
guards, numeric/ordinal/dimension constraints and full-text indexes/triggers,
then terminal-job acknowledgements for bounded outbox reconciliation scans.
Tenant-owned relations use composite tenant foreign keys. Node repositories set
transaction-local tenant context; missing context yields no tenant rows. The
application role is neither owner nor `BYPASSRLS`. Users are global identity rows;
the application has read-only identity/membership access. Historical extraction,
evidence, corrections and findings reject ordinary application updates/deletes.
The offline owner can perform an explicit maintenance purge; a complete retention
workflow is not implemented.

Amounts, prices, quantities and deltas use PostgreSQL `numeric(38,12)`. Runtime
contracts accept bounded decimal strings; serializers preserve strings and
BigInt byte counts. Source extraction and financial policy remain future work;
the current shared helpers implement exact subtotal/tax checks and amount/currency
reconciliation without treating null as zero.

Prisma is pinned to 7.10.1 with a matching client/PG adapter. Prisma 7 uses
`Unsupported("vector")`/`Unsupported("tsvector")`; custom SQL migrations and tagged,
parameterized raw queries implement pgvector and PostgreSQL full-text support.
Vectors remain dimensionless in storage with profile/dimension constraints and
exact filtered search; no arbitrary embedding model or ANN performance is assumed.
Prisma 8's extension-pack API is release-candidate functionality and is not used.
Sources: [Prisma 7](https://www.prisma.io/docs/orm/v7),
[extension types](https://www.prisma.io/docs/postgres/database/postgres-extensions),
[safe raw queries](https://www.prisma.io/docs/orm/v7/prisma-client/using-raw-sql/raw-queries).

Diagnostic commands create a job, audit event and outbox record in one database
transaction. A restricted dispatcher discovers opaque IDs, re-enters a tenant
transaction, and publishes deterministic BullMQ jobs. Publication is at least
once; consumers use database claims, three-attempt limits, expiring leases and
fencing tokens. Terminal acknowledgements are committed with job results. Idle
dispatcher connection errors are handled, and unexpected worker exits use Docker's
`unless-stopped` policy. Redis loss can be reconciled from pending records on subsequent
dispatch sweeps. This mechanism is exercised by infrastructure checks only; full
document-stage fairness, cancellation and page checkpoints remain unimplemented.

## API, logging and readiness

| Endpoint                                  | Access / behavior                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET /health/live`                        | Unauthenticated process liveness, independent of dependencies                                   |
| `GET /health/ready`                       | API checks DB schema/extension, Redis and versioned S3 bucket; 503 when a check fails/times out |
| `GET /api/v1/me`                          | Verified subject's active organization identity and role                                        |
| `GET /api/v1/documents?limit=20`          | Tenant-scoped list, limit 1â€“100, no deleted documents                                         |
| `POST /api/v1/system/checks`              | Reviewer/admin, JSON `{}`, UUID `Idempotency-Key`, 202 and `Location`                           |
| `GET /api/v1/jobs/:id`                    | Tenant-scoped status and actual diagnostic result                                               |
| `GET /api/v1/admin/foundation`            | Admin-only foundation scope metadata                                                            |
| Worker `GET /health/ready`                | Additionally checks dispatcher DB role, active worker and authenticated Python capabilities     |
| Processor `GET /health/ready`             | Actual parser imports and Tesseract executable availability                                     |
| Processor `GET /internal/v1/capabilities` | Service authentication; v1 JSON contract, `processingImplemented: false`                        |

Express uses focused routes/controllers, authentication and validation middleware,
and shared business services/repositories. JSON bodies are capped at 32 KiB;
requests are rate-limited, CORS origins explicit, proxy trust disabled and errors
centralized with safe codes and correlation IDs. API and processor logs omit
tokens, cookies, request bodies and signed object URLs. Request/job/document IDs
are carried in structured log contexts when applicable; no source documents are
processed synchronously by public handlers.

The React app calls the real API through Vite's development proxy or nginx's
Compose reverse proxy. Dependency cards reflect live readiness; protected lists
and roles come from PostgreSQL. Its diagnostic button creates and polls a real
worker job. Empty document state is not populated with sample results.

## Host development and OCR dependencies

To run the API and Vite on Windows while keeping the worker and its private Linux
processor inside Docker:

```powershell
npm run local:up
docker compose stop api web
npm run generate
npm run db:migrate
npm run db:seed
# Separate terminals:
npm run dev:api
npm run dev:web
```

Do not also run the Compose API/web on the same host ports. Keep the worker in
Docker so it can reach the private processor and sign storage references using
the processor's internal MinIO origin. Host URLs in
`.env` use loopback; Compose explicitly overrides them with service DNS names.
`npm run db:migrate` applies versioned migrations using the owner URL; it never
uses `db push` or auto-resets a volume.

The processor image installs Tesseract 5 with English and orientation data, plus
the native runtime needed by pinned Pillow/PDFium/numpy wheels. PDF rendering uses
pypdfium2; Ghostscript and Poppler are not required by this selected foundation.
Keep PDFium concurrency process-based when processing is implemented. Additional
OCR languages require explicit data installation and later separate evaluation.

Host Windows Python is optional. For it, install a trusted Tesseract 5 Windows
build, add its executable directory to `PATH`, and ensure `eng.traineddata` and
`osd.traineddata` are available under the configured tessdata directory. Tesseract
does not publish a current official Windows installer; use Docker for the
reproducible OCR environment ([official distribution guidance](https://tesseract-ocr.github.io/tessdoc/Downloads.html)).
`tesseract --version` and `tesseract --list-langs` should succeed. A missing
executable makes processor readiness fail, while liveness remains available.

## Dependency reproducibility and local limitations

Node dependencies are locked in `package-lock.json`; Python dependencies and
platform wheels are locked in `services/document-processor/uv.lock`. Image bases
are digest-pinned. MinIO/mc source revisions and tarball checksums are fixed in
`infra/Dockerfile.minio`, with upstream licenses included in the image. Native
Debian packages are resolved during the image build; record the built image/native
versions for full environment reproduction because a base digest alone does not
freeze subsequent apt repositories.

`npm run infra:prepare` downloads the pinned MinIO/mc source archives to ignored
`.cache/sources` files and verifies their SHA-256 checksums. Docker verifies those
checksums again before compiling. `npm run local:up` performs this preparation
before Compose startup. This avoids unreliable Git/HTTP2 transfers inside the
builder while retaining reproducible source inputs. Do not edit or commit the
cache archives.

The [MinIO upstream repository](https://github.com/minio/minio) is archived and
source-only. This requested local dependency is built from source and is not
presented as an actively maintained production storage choice. No silent storage
substitution was made. Go parallelism is bounded during the first build.
Backend IAM is restricted to the configured bucket, not root administration;
per-organization authorization is enforced by Node and tenant object prefixes.
Further per-organization storage credentials belong to deployment hardening.

The lockfile overrides Prisma config's Effect dependency to patched 3.22.6,
remaining within Effect 3, after the upstream
[ReDoS advisory](https://github.com/advisories/GHSA-7589-6fvf-x4pw). Prisma generation,
migrations and application checks must continue to pass with that override.
The rate limiter uses its patched 8.x release. Do not run `npm audit fix --force`
to silently replace the supported Prisma baseline with another major.

Health checks establish connectivity and basic capabilities, not extraction
quality, production availability or malware safety. A scanner, bounded parser
subprocess execution, actual OCR/LLM jobs, upload sealing, long-document handling,
correction APIs and search endpoints are not implemented by this foundation.
