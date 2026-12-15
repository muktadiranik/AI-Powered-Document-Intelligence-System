# AI-Powered Document Intelligence System

An implemented local foundation and ingestion pipeline: React/Vite/TypeScript,
Express, BullMQ workers, a private Python service, PostgreSQL/pgvector, Redis and
MinIO. Multiple-file uploads, digital extraction, bounded OCR, raw spreadsheet
ingestion, durable recovery and cancellation are implemented. Invoice extraction
has a worker-orchestrated provider integration and evidence-backed persistence;
deterministic financial findings and duplicate candidates run in shared Node
services. Dedicated cross-document reconciliation runs asynchronously, with
audited corrections and stale-result tracking. The [versioned REST API](docs/api.md) now includes
review/history, authorized originals/extracted previews, and PostgreSQL keyword/vector/hybrid search.
The [OpenAPI specification](docs/openapi.json) and `npm run api:examples` describe runnable requests.
The [React review workspace](docs/frontend.md) includes uploads/progress,
document/evidence review, audited header and line corrections, search, spreadsheet
mapping, reconciliation and revision history. See [frontend verification](docs/frontend-verification.md).

## Start locally

Install Node.js 24 LTS, npm 11 and Docker Desktop with Linux containers. From the
repository root:

```powershell
npm ci --ignore-scripts
npm run generate
npm run local:setup
npm run local:up
npm run --silent local:token -- reviewer
```

Open [the frontend](http://localhost:15173), paste the generated token, click
**Connect**, open **Activity & history**, then **Run infrastructure check**. The job exercises the actual
database-to-queue dispatch, worker, S3 versioned round-trip and private Python API.
The initial MinIO source build and OCR image download can take several minutes.
The setup command preserves an existing `.env`; no usable secrets are committed.

Use **Upload files** to submit a mixed file batch and inspect individual
outcomes, persisted unit progress and normalized artifacts. See the
[ingestion API, limits and recovery guide](docs/ingestion.md).

See [document adapters and the large-PDF benchmark](docs/document-adapters.md) for
OCR policy, coordinates, spreadsheet provenance, formulas/caches and measured scope.

See [invoice extraction](docs/invoice-extraction.md) for the opt-in provider setup,
bounded chunks, evidence validation, spending limits and deterministic test mode.
LLM inference is disabled by default; live-model accuracy is unmeasured.

See [deterministic financial validation](docs/financial-validation.md) for explicit
decimal/rounding policies, evidence-backed arithmetic, duplicate candidates and
immutable assessments. Missing conventions produce `insufficient_evidence`.

See [cross-document reconciliation](docs/reconciliation.md) for PDF/PDF and mapped
spreadsheet source groups, versioned profiles, matching/aggregation rules, jobs,
corrections and recalculation. [Actual checks](docs/reconciliation-verification.md)
separate implemented behavior from unmeasured accuracy/performance.

- API: [liveness](http://localhost:3000/health/live), [readiness](http://localhost:3000/health/ready).
- Worker: [readiness](http://localhost:3001/health/ready).
- Private processor: readiness is checked inside Docker; workers reach it over the private network.
- MinIO console: [localhost:19001](http://localhost:19001), using the locally generated root credentials in `.env`.

```powershell
docker compose ps
docker compose logs --tail 100 api worker
docker compose down
```

`down` retains named volumes. Do not delete volumes to fix a migration or credential
problem without preserving their data. See [local development and authentication](docs/foundation.md)
for Windows prerequisites, host development, configuration, roles and diagnostics.

## Checks

The [current acceptance review](docs/acceptance-report.md) marks the full system
**not complete** and maps all R01–R24 requirements to actual evidence and remaining
work. Use the [reproduction commands](docs/acceptance-commands.md) and
`npm run demo -- --allow-interruption` for the explicitly labelled synthetic demo.
Live LLM/embedding quality remains blocked by unavailable credentials.

Operational controls and deployment duties are described in the
[operations runbook](docs/operations.md), [security model](docs/security.md),
[backup/recovery procedure](docs/backup-recovery.md), and
[actual hardening checks](docs/operations-verification.md).

The [testing and evaluation guide](docs/testing-and-evaluation.md) documents the
single Vitest runner, Supertest, pytest, React Testing Library, Playwright,
credential-gated live tests, frozen labeled datasets and metric denominators.
Use `npm run test:system -- --with-services` for a reproducible local regression
run with machine-readable and human-readable reports. `npm run eval:run`
measures actual normalization/OCR on labeled synthetic sources; unavailable
model or representative-data evaluations remain explicitly **not run**.
See [actual evaluation results](docs/testing-evaluation-verification.md).

For dedicated real-service stress and recovery runs, use the
[performance benchmark protocol](docs/performance-benchmark.md). It includes a
zero-provider-cost mode, explicit full OCR/LLM modes, concurrency profiles and
[measured capacity and limitations](docs/performance-verification.md).

```powershell
npm run check
uv sync --project services/document-processor --frozen
npm run python:check
# Requires the running Compose stack:
npm run test:integration
npx playwright install chromium
npm run test:e2e
npm run test:processing
npm run test:adapters
# Intentionally stops and restores this project's dependencies:
npm run test:acceptance
```

The [ingestion verification report](docs/ingestion-verification.md) and
[foundation report](docs/foundation-verification.md) record checks actually
executed and environmental limitations. CI runs static/unit/Python checks on
Windows and Linux, and real Compose/browser/outage tests on Linux.

## Repository

| Directory                     | Responsibility                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `apps/web`                    | React/Vite UI; no infrastructure or signing credentials                                                   |
| `apps/api`                    | Express routes, middleware and controllers                                                                |
| `apps/worker`                 | BullMQ consumer, bounded outbox dispatcher and worker health                                              |
| `services/document-processor` | Private FastAPI capabilities and native dependencies; no database client                                  |
| `packages/contracts`          | Runtime TypeScript schemas and versioned private JSON contracts                                           |
| `packages/business`           | Tenant persistence, infrastructure adapters, authentication, Decimal validation and amount reconciliation |
| `prisma`                      | Initial models and reviewed versioned SQL migrations                                                      |
| `infra`                       | Dockerfiles, scoped infrastructure identities, initialization and nginx                                   |
| `tests`                       | Unit, browser and synthetic format fixtures                                                               |
| `docs`                        | Planning, operating instructions and measured verification                                                |

The original [requirements](docs/requirements.md), [architecture](docs/architecture.md),
[data model](docs/data-model.md), [implementation plan](docs/implementation-plan.md)
and [traceability](docs/traceability.md) retain the full product plan. Synthetic
1,000-page measurements are scoped in the performance report; representative
extraction accuracy and production readiness remain unestablished.
