# Foundation verification

Historical foundation delivery report. The [ingestion verification](ingestion-verification.md)
supersedes its future-work statements for uploads, bounded parsing and orchestration.

Executed on 2026-12-12 (Asia/Dhaka) in the Windows workspace using Docker Desktop
Linux containers. This report records foundation checks, not document-processing
quality or production capacity.

## Actual environment

| Component                   | Observed version / configuration                                                |
| --------------------------- | ------------------------------------------------------------------------------- |
| Host Node/npm               | Node 26.12.0, npm 11.20.0                                                       |
| Host Python/uv              | Python 3.12.10, uv 0.13.1                                                       |
| Docker                      | Desktop 4.95.0, Engine 29.8.2, Linux/amd64 containers                           |
| Container Node/npm          | Node 24.24.0, npm 11.21.3                                                       |
| Container Python/OCR        | Python 3.12.16, Tesseract 5.3.0, English/orientation runtime installed          |
| Database                    | PostgreSQL 17.12, pgvector 1.0.0                                                |
| Redis                       | 8.2.13, authenticated, AOF, noeviction                                          |
| Prisma                      | CLI/client/PG adapter 7.10.1, generated client and three applied SQL migrations |
| Locked application versions | React 19.3.1, Vite 8.4.2, TypeScript 5.9.3, Express 5.3.0, BullMQ 6.7.14        |
| Private API                 | FastAPI 0.168.0 with the complete dependency graph in `uv.lock`                 |
| MinIO source                | `7aac2a2c5b7c882e68c1ce017d8256be2feea27f`                                      |
| MinIO mc source             | `77f82e18b5401a65958f1619df6ebb994634bd88`                                      |

The official pgvector/Prisma assessment is version-specific: supported Prisma 7
uses unsupported database types, versioned custom SQL and tagged parameterized
queries; the newer Prisma 8 extension-pack API remains a release-candidate choice
outside this foundation. See [the implementation guide](foundation.md#persistence-search-types-and-dispatch)
and [search repository](../packages/business/src/repositories/search.ts).

## Executed checks

| Command / check                                                 | Actual result                                                                                                                                                                         |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm install`, lock resolution and Prisma validation/generation | Passed; real `package-lock.json` and generated client                                                                                                                                 |
| `uv lock`, `uv sync --frozen`                                   | Passed; locked Windows and Linux native dependencies install                                                                                                                          |
| `npm run check`                                                 | Passed: generation, all workspace/tool TypeScript checks, ESLint, Prettier, 27 unit/API tests and Vite production build                                                               |
| `npm run python:check`                                          | Passed: Ruff lint/format, strict mypy and 5 tests                                                                                                                                     |
| `npm run infra:prepare`                                         | Verified fixed archive SHA-256 values; Docker verified them again before compiling                                                                                                    |
| Compose build/start with health waiting                         | Passed; web, API, worker, processor, PostgreSQL, Redis and MinIO healthy; migration and storage-init jobs exited successfully                                                         |
| `npm run db:migrate` and local seed                             | Passed from a fresh volume; migrations 001/002 applied first, then forward migration 003 applied without reset; repeat Compose migration run found the schema current                 |
| `npm run test:integration`                                      | Passed against real running services; assertions detailed below                                                                                                                       |
| `npm run test:e2e`                                              | 1 Chromium test passed against the live frontend and API; authenticated reviewer submitted and observed a completed worker job                                                        |
| `npm run test:acceptance`                                       | Passed after the dispatcher recovery fix; four real dependency outages and a stopped-worker durable-command test                                                                      |
| Credential separation                                           | Verified API lacks owner, storage-root and dispatcher credentials; Python lacks database, Redis and S3 credentials                                                                    |
| Role privileges                                                 | Verified `docintel_app` and `docintel_dispatcher` are neither superusers nor RLS-bypass roles                                                                                         |
| npm advisory audit                                              | Zero known npm vulnerabilities reported after the rate-limiter update and patched Effect 3.x override; this is not a security certification or an audit of all native/Go dependencies |

The integration suite exercised live authentication and viewer/reviewer/admin
authorization; two-organization RLS and context reset on pooled connections;
composite tenant foreign-key rejection; exact `numeric(38,12)` persistence and
string serialization; append-only extraction rejection; parameterized vector
insertion/exact nearest-neighbor search and keyword search; dimension validation;
S3 versioned PUT/GET/DELETE using the restricted backend identity; the restricted
dispatcher role; expired/duplicate lease fencing; concurrent idempotent command
submission producing one outbox/job result; and the actual frontend reverse proxy.
Synthetic integration documents/embeddings were cleaned up. Diagnostic job/audit
history remains visible as actual test execution history.

The outage suite stopped and restored this Compose project's Redis, PostgreSQL,
MinIO and processor in turn. Required readiness returned 503 with the relevant
dependency marked down; the checked process's liveness remained 200; recovery
returned readiness to 200. It then stopped the worker, committed a diagnostic
command through the API, restarted the worker and observed successful execution.
All seven long-lived services were restored healthy. This does not constitute a
backup/restore drill or prove RPO/RTO, full Redis data-loss recovery, or exactly-once
external-provider billing.

## Problems encountered and resolutions

1. The managed sandbox initially blocked Docker's named pipe, DNS and API-test
   loopback sockets. The checks were rerun with the authorized access required by
   this environment; they passed. Ordinary sandbox-only runs are not presented as
   passing evidence.
2. GitHub Git TLS and Docker's remote HTTP2 source transfers failed. A bounded
   Node preparation command now downloads immutable archives with checksum
   verification; Docker builds from the verified cache and verifies it again.
   Both MinIO binaries then compiled successfully from source.
3. Windows reserved port 5432 and had other services on 6379, 5173 and 9000/9001.
   Existing services were left intact. Configurable defaults now use PostgreSQL
   55432, Redis 56379, web 15173 and MinIO 19000/19001; API/worker/processor remain
   3000/3001/8000. The documented startup completed with these ports.
4. The first PostgreSQL outage test exposed an unhandled idle dispatcher-pool
   error that terminated the worker. The dispatcher now handles that event with
   safe structured logging and reconnects on subsequent checks/dispatch. The worker
   also has an explicit restart policy. The complete outage suite then passed.
5. Initial npm advisories were resolved with the patched rate limiter and an
   Effect 3.22.6 override for Prisma config. Prisma generation, migrations and
   runtime integration passed with that override.

## Remaining limitations

There is no remaining blocker for the listed local foundation acceptance checks.
GitHub Actions is configured with pinned official action revisions but was not
executed on GitHub: this workspace has no Git repository/remote. Its commands were
executed locally, with the application runtime exercised in Linux containers.
The host Node 26 tooling emits a non-blocking `module.register()` deprecation
warning from tsx; the pinned Node 24 container runtime passed.

MinIO upstream is archived; the requested implementation is a source-pinned local
dependency, not a claim of maintained production storage. Production TLS/IAM,
interactive OIDC sessions, malware scanning, untrusted parser subprocesses,
uploads, extraction/OCR/LLM orchestration, document review/correction, public
search/comparison and retention/backup workflows remain future milestones.

**Not measured:** extraction accuracy, financial field quality, duplicate or
reconciliation accuracy, semantic retrieval quality, 1,000-page resource behavior,
throughput, latency percentiles, provider cost and production recovery objectives.
No fixture or connectivity test is represented as those measurements.
