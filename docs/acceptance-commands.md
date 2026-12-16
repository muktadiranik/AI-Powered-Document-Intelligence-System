# Reproducing acceptance checks

Run PowerShell at the repository root. These commands use the real local stack;
fault tests must run sequentially on an idle project. They retain existing data
and create named synthetic fixtures. Do not reset or remove volumes to rerun them.

## Startup

Install Node 24 with npm 11, Python 3.12, uv 0.13.1 and Docker Desktop with WSL2/Linux
containers. Linux must support the configured Landlock/seccomp/resource controls.
The supported Windows OCR runtime is the processor container, which includes English
and orientation data. See [setup](foundation.md) for additional OCR languages.

```powershell
npm ci --ignore-scripts
npm run local:setup
uv sync --project services/document-processor --frozen
npm run local:up
docker compose ps
```

Open `http://localhost:15173/login` after [Google setup](google-authentication.md)
and an operator invitation. Offline local-auth suites instead require a fresh,
explicit test configuration created with `npm run local:setup -- --local-auth`;
only there use `npm run --silent local:token -- reviewer` and the token form.
Never save tokens in reports or source. API and worker readiness are on ports
3000 and 3001. Python has no public host port. Compose runs migrations and seeding;
`npm run db:migrate` applies reviewed migrations separately using the owner DSN.
No provider credentials are required for local ingestion/OCR or deterministic tests.

For React development use `npm run dev:web`; for host Express/worker development
use `npm run dev:api` and `npm run dev:worker` with the documented host URLs in `.env`.
Do not run a second worker against a fault-test stack accidentally. Vite development
proxying and production nginx SPA routing are described in [frontend.md](frontend.md).

## Tests and evaluation

Static/unit checks run without a live Google account. The legacy full system,
demo and fault suites require an explicit local-auth test environment, as used
by CI. Do not switch a shared Google deployment to local mode to run them.
`npm run test:google-auth` independently uses synthetic provider keys/SDK fixtures
with real database/Redis and reports live Google as unverified.

```powershell
npm run check
npm run python:check
npx tsx scripts/acceptance-stack.ts
npm run test:system -- --with-services --skip-static
npm run test:coverage-recovery
npm run test:index-handoff
npm run test:operations
npm run test:operations-metrics
npm run test:operations-migrations
npm run test:embedding-budget
npm run ops:backup-drill
npm run eval:validate
npm run eval:run -- --split development
```

`check` runs Prisma generation, all TypeScript checks, ESLint, formatting, Vitest
(including Supertest and React Testing Library), and production builds. The system
runner executes actual formats/OCR, durable workers, financial/reconciliation/API
tests, Playwright, outages and synthetic development evaluation. Its static skips
are intentional only when `check` and `python:check` were run separately.

The coverage regression temporarily hides the **actual** Tesseract executable from
the processor's PATH, then restores it and retries missing units. It does not
substitute an OCR response. Operations and backup tests temporarily stop services.
The index-handoff regression uses a controlled stale-revision timing fixture with
real database jobs/outbox records, then restarts the real worker to finish indexing.
The isolated migration/restore projects use new volumes and no host ports.

For targeted search checks with deterministic embeddings:

```powershell
docker compose -f compose.yaml -f infra/compose.api-tests.yaml up -d --no-deps --wait api worker
npm run test:api
docker compose up -d --no-deps --wait api worker
npm run test:e2e
```

The API overlay is explicitly FAKE embedding transport. It verifies actual pgvector,
FTS, ranking, filters and index lifecycle, not language-model semantics. Production
source/index behavior changes require reindexing existing documents through
`POST /api/v1/documents/:id/reindex` with an authorized reviewer and UUID idempotency key.

Live tests are blocked in this review by absent credentials and the user's chosen
scope. If enabled later, configure current model/prices/positive budgets in private
environment files and follow [invoice extraction](invoice-extraction.md) and
[evaluation](testing-and-evaluation.md). Commands are `npm run test:live` with explicit
`RUN_LIVE_LLM=1`, then `npm run eval:capture -- --run <results.json> --live` and
`npm run eval:score -- --run <results.json> --predictions <predictions.json>`.
Do not score fake/oracle outputs as model accuracy or open held-out labels for tuning.

## Demonstration

```powershell
npm run demo -- --allow-interruption
# Optional: keep the labelled fake providers active for interactive UI review:
npm run demo -- --allow-interruption --keep-demo-providers
# Restore normal configured providers afterward:
docker compose up -d --no-deps --wait api worker
```

The demo streams a digital PDF, scanned PNG and multi-sheet XLSX, polls persisted
progress, reads actual text/OCR/cell evidence, runs a worker extraction on labelled
CSV using the **FAKE** provider, compares two actual PDFs with **controlled financial
observations**, corrects an observed total with an audit reason and `If-Match`, checks
revalidation/stale results, compares PDF/XLSX using sheet-2 column mappings, performs
real FTS and pgvector/hybrid retrieval with **FAKE bag-of-words embeddings**, and
recovers a failed job after a real processor outage. It records durable IDs, values,
findings and UI links under `test-results/demo/<run>/` without credentials.

The controlled PDF observations simulate a wrong extraction (104 against printed
105). They are not an LLM result. The demonstration's financial mismatch comes from
the deterministic cross-document comparison. Revalidation preserves
`insufficient_evidence` for unknown accounting conventions; it does not pretend
those rules passed. Default completion restores the normal provider configuration.

## Benchmarks

Safe full-stack mode disables external providers. Choose a **fresh** output folder:

```powershell
npm run bench:run -- --mode safe --scenario digital --digital-pages 1000 --workers 2 --processor-slots 2 --timeout-minutes 90 --output test-results/performance/acceptance-digital
npm run bench:run -- --mode safe --scenario all --allow-interruption --digital-pages 1000 --ocr-pages 8 --output test-results/performance/acceptance-safe
npm run bench:report -- test-results/performance/acceptance-safe/report.json
```

A separately bounded adapter-only run preserves report files through a bind mount:

```powershell
$runName = 'digital-' + (Get-Date -Format yyyyMMddHHmmss)
$reports = New-Item -ItemType Directory -Path "test-results/acceptance/$runName"
$processorImage = docker image inspect docintel-foundation-document-processor:latest --format '{{.Id}}'
docker run --rm --network none --read-only --tmpfs /tmp:size=2g --memory 2g --cpus 2 --pids-limit 64 --cap-drop ALL --security-opt no-new-privileges:true --mount "type=bind,source=$($reports.FullName),target=/reports" $processorImage python -m document_processor.benchmark --generate-pages 1000 --generated-kind digital --workers 2 --ocr-mode never --output /reports/report.json
```

Permit the project drive in Docker Desktop file sharing. Report output must be
persistent: stopped containers lose tmpfs files. This run excludes public API,
queue, storage and LLM work; sampled per-unit child RSS is not whole-container peak.
The synthetic repeated content establishes a narrow resource observation only.

Large OCR modes are explicit and may require substantially more time/resources:

```powershell
npm run bench:run -- --mode full --scenario scan --ocr-pages 1000 --timeout-minutes 180 --output test-results/performance/acceptance-full-scan
npm run bench:run -- --mode full --scenario mixed --ocr-pages 1000 --timeout-minutes 180 --output test-results/performance/acceptance-full-mixed
```

These commands do not enable paid LLM calls. Live benchmarking additionally requires
`--allow-live-llm`, configured credentials and positive budgets; it was **not run**.
See [benchmark protocol](performance-benchmark.md) for stage/queue timings, concurrency,
interruptions, safe/full modes and resource-sampling limitations. Never extrapolate
small fixtures or this synthetic adapter run into production daily throughput.
