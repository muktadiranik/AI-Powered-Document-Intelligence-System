# Ingestion verification

Executed on 2026-12-12 (Asia/Dhaka) in the current Windows workspace using
Docker Desktop Linux containers. These are executed functional checks. The
[operation guide](ingestion.md) separates implemented scope, policy defaults and
remaining product work.

## Environment and migrations

- Container runtime: Node 24.24.0 and Python 3.12.16.
- Host tooling: Node 26.12.0, Python 3.12.10, npm 11 and uv 0.13.1.
- PostgreSQL 17.12, pgvector 1.0.0, Redis and source-pinned local MinIO.
- All four versioned Prisma SQL migrations are applied. Migration 004 ran against
  the existing database without resetting volumes or removing prior work.
  Subsequent startup reported no pending migrations.
- Locked additions include AWS client/lib-storage/presigner 3.1189.0, PyJWT 2.15.1
  and defusedxml 0.7.1. BullMQ remains 6.7.14 and Prisma 7.10.1. XLS fixture writer
  xlwt 1.3.0 is development-only; xlrd 2.0.2 is the reader.

## Executed checks

| Command / suite                                                | Actual result                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docker compose up --build --detach --wait --wait-timeout 600` | Passed. Migration/seed completed; all seven long-running services became healthy.                                                                                                                                                    |
| `npm run check`                                                | Passed generation, TypeScript checks, ESLint, Prettier, **39 tests in four files**, and the production Vite build. Subsequent logging/UI changes were type-checked, linted and rebuilt.                                              |
| `npm run python:check`                                         | Passed Ruff, formatting, explicit strict mypy configuration (**nine source files**) and **16 pytest tests**.                                                                                                                         |
| `npm run test:integration`                                     | Passed actual PostgreSQL RLS/composite-FK/immutable-history/Decimal checks, pgvector/FTS, scoped S3 versioned round-trip, restricted dispatcher identity, fenced diagnostic attempts, durable queue execution and API reverse proxy. |
| `npm run test:processing`                                      | Passed **ten assertion groups** across **16 synthetic document records**. Report: `test-results/processing-acceptance.json`; completion recorded at 2026-12-12 15:59:21 UTC.                                                         |
| `npm run test:e2e`                                             | Passed **two Chromium tests**, including mixed upload, successful PDF artifact inspection and failed-file monitoring. Screenshot: `test-results/ingestion.png`.                                                                      |
| `scripts/sandbox-check.py` through Docker stdin                | Passed eight actual checks: denied child networking, denied parent environment reads, denied outside writes, bounded memory, readable authorized source, writable scratch, enforced CPU limit and enforced output-file limit.        |

`npm run test:acceptance` also passed actual Redis/PostgreSQL/MinIO/processor outages:
readiness returned 503, liveness stayed 200, dependencies recovered, and a queued
database command survived a worker outage. The final worker/browser check also
confirmed shared request, document and job IDs in structured processing logs.

The browser output directory is separate so Playwright does not erase the
processing acceptance report. Fault tests deliberately restart services and retain
synthetic immutable run histories for inspection.

## Requested acceptance mapping

| Acceptance criterion                          | Executed evidence                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mixed valid and corrupt files are independent | PDF, JPEG, PNG, two-frame TIFF, two-sheet XLSX, legacy XLS and CSV succeed in one mixed batch. Corrupt PDF and unsupported bytes fail independently. A PDF named `../../misnamed.csv` is classified by bytes and stored under a UUID key. Actual SHA-256 and immutable source versions are checked. |
| Duplicate delivery does not duplicate records | Five extra BullMQ deliveries create no extra units, attempts or artifacts. Manifest replay returns the original batch; conflicting reuse returns 409. Identical bytes create a separate document with an advisory link, without creating or merging business invoices.                              |
| Worker interruption allows recovery           | SIGKILL and restart during a 12-page run records `WORKER_LOST`, recovers expired leases and completes the run. Committed units retain their original attempt counts.                                                                                                                                |
| Failed pages preserve successful pages        | A three-page PDF with one oversized page finishes `partially_succeeded` with two successful pages. Failed-only retry preserves successful attempt counts. Full reprocessing creates version 2 and retains old artifacts.                                                                            |
| Cancellation stops further scheduling         | A synthetic 1,000-page PDF discovers 1,001 persisted units including its probe. Outstanding scheduling stays within its configured window. Cancellation leaves no queued/running units or undelivered outbox rows and creates no later attempts.                                                    |
| Organization isolation                        | A member of a second organization receives 404 for the first organization's document, job, units, batch and artifact. Application-role RLS reads return zero matching documents. Viewer writes are denied.                                                                                          |

Additional checks reject a 1,001-page PDF and an over-limit manifest. A processor
outage exhausts exactly three persisted attempts with measured backoff gaps no
shorter than the configured exponential schedule; explicit failed-unit retry
succeeds after restoration. A deliberately written orphan output is deleted using
its existing cleanup intent after capability expiration; subsequent S3 reads return 404. Failed/interrupted attempt output keys are also checked for deletion.

The final targeted `npx tsx scripts/processing-smoke.ts` check passed a real PDF
run after private-network configuration and verified cancellation before any bytes
arrive: the batch completes with an individual `cancelled` file outcome. This
resolves an edge case where the job was cancelled but its pending file kept the
batch displayed as uploading. This targeted check is also configured in CI.

## Failures found and resolved

The first parser request failed closed with `SANDBOX_UNAVAILABLE` because library
discovery ran after filesystem confinement. Loading libseccomp before confinement
fixed it; subsequent actual sandbox checks and PDF processing passed. An initial
cleanup test incorrectly required rows to remain pending after cleanup had already
finished; it now checks terminal deletion and an actual orphan object. CSV fixture
assertions were corrected to preserve deliberate newline data across platforms.
Those initial failing runs are not represented as passing runs.

Windows FastAPI TestClient creates a loopback socket pair. Restricted agent-network
execution hung during its creation; checks passed with local network access.
This was an execution-environment constraint. Native Windows private processing
remains deliberately blocked; the supported parser runtime is the Linux Docker
image with sandbox controls enforced.

There is no remaining blocker for the listed local checks. GitHub Actions is
configured but has not run on GitHub because this workspace has no Git repository
or remote. Host tsx emits a non-blocking `module.register()` deprecation warning
under Node 26; the Node 24 container runtime passed.

## Measurement limits

The 1,000-page check establishes discovery, persistence, scheduling bounds and
cancellation on a synthetic source. It is **not** a full 1,000-page extraction
benchmark, a peak-memory measurement or a throughput claim. OS enforcement checks
establish rejection behavior, not typical memory consumption.

OCR execution, invoice grouping/extraction, business duplicate detection, search
quality, financial accuracy, provider cost, production fairness/throughput,
malware scanning and backup/restore remain subsequent work. Native PDF/XLS decoding
is protected by process/container memory and time limits; exact decoded-byte
accounting for every native filter is not claimed.
