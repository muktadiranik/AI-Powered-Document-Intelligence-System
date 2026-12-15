# Performance benchmark protocol

This is a local stress/recovery benchmark of the real Express → PostgreSQL outbox →
BullMQ → Node worker → private Python sandbox → MinIO path. It retains failed and
partial outcomes. Synthetic repeated pages exercise scheduling and resource use;
they are **not representative business documents or extraction-accuracy evidence**.
See [measured results](performance-verification.md) before interpreting targets.

## Prerequisites and safe mode

Use the documented [Windows/Docker Desktop setup](foundation.md), locked npm and
uv environments, seeded local reviewer, and an idle local Compose project. Keep
`.env` private. The owner database connection is used for **read-only** measurements;
all document/job writes use the authenticated API. The benchmark refuses to start
when processing jobs are queued/running. It never removes volumes or existing data.
Records and object versions produced by a run remain available for review.

```powershell
npm ci --ignore-scripts
npm run generate
uv sync --project services/document-processor --frozen
npm run local:up
# Small baseline, two worker settings, no provider calls:
npm run bench:run -- --scenario sweep --output test-results/performance/my-sweep
# Full safe suite: 1,000 digital pages; 16 scanned and 16 mixed pages;
# seven valid formats plus corrupt PDF; explicit local worker interruption/retry:
npm run bench:run -- --mode safe --scenario all --allow-interruption --digital-pages 1000 --ocr-pages 16 --workers 2 --processor-slots 2 --uploads 2 --output test-results/performance/my-run
# Optional second terminal, during a run: actual unit/Tesseract process sampling:
services/document-processor/.venv/Scripts/python.exe benchmarks/observe.py --report test-results/performance/my-run/report.json --seconds 5400
# After completion, add detailed persisted stage timing and child summaries:
npx tsx benchmarks/enrich.ts test-results/performance/my-run/report.json
```

The default mode forcibly sets LLM and embeddings to `disabled`, regardless of
normal application configuration. No provider network calls or token charges are
allowed; the ledger must contain zero calls. Safe mode caps the scanned/mixed
workload at 32 pages **per file** (default 8); recovery and format fixtures add
a small fixed OCR workload. Digital PDFs default to 1,000 pages. Use
`--digital-pages 16 --scenario digital` for a short smoke test. No OCR engine is
faked: scanned fixtures invoke the installed Tesseract executable in Linux.

`--scenario` selects `sweep`, `digital`, `scan`, `mixed`, `batch`, `resilience`,
`limits`, or `all`. `--uploads 1..4` bounds parallel **streamed** upload requests;
`--workers 1..8` changes BullMQ concurrency; `--processor-slots 1..2` changes both
the global worker permit limit and private Python capacity. Per-document in-flight
capacity stays two, scheduling four units at a time. The sweep uses worker 1 and
2 with other profile settings fixed. Repeat `batch` with different `--uploads`
values in fresh output directories for a controlled upload sweep.

Every case saves a Compose override without credentials. Two processor slots use
512 MiB address-space limits per sandbox and a 128 MiB source cache inside the
2 GiB/2 CPU processor container; one slot uses 1 GiB and a 512 MiB cache. Python
rejects aggregate configured unit limits plus cache above its memory budget
(default 1.75 GiB, leaving 256 MiB headroom in Compose). If changing that budget,
also size the container accordingly. It validates its 1–2 slot setting and rejects envelopes above its configured per-unit
memory capacity. Sources in active use are pinned; a cache lock prevents concurrent
downloads/evictions of the same immutable source. A full pinned cache fails
explicitly with retryable `RESOURCE_BUSY`. Each sandbox still receives one page,
frame, or sheet chunk. No whole-document raster array is introduced.

Fault injection requires `--allow-interruption` because it sends SIGKILL to this
project's local worker. The recovery case records committed attempt/artifact IDs,
checks `WORKER_LOST`, and verifies those IDs survive without replay. Five repeated
queue deliveries must create no additional attempts/artifacts. The partial case
has two valid pages and one deliberately oversized page; retry preserves successful
pages and correctly leaves the intrinsically invalid page failed. The page-limit
case rejects 1,001 pages with `LIMIT_EXCEEDED`.

`--timeout-minutes` bounds each case (default 60, maximum 360). A timed-out case
records its error and cancels unfinished benchmark jobs. Normal completion and
caught errors restore the original Compose configuration without modifying `.env`.
After forcibly terminating the runner itself, restore explicitly:

```powershell
docker compose up -d --no-deps --wait api worker document-processor
```

Do not benchmark concurrently with another benchmark or business workload. Container
resource use, Docker Desktop scheduling, antivirus, host load, cache warmth and
database history all affect results. Review running jobs before manually restoring
or restarting services.

## Full OCR and explicitly paid LLM mode

Full OCR is opt-in and still disables paid providers unless explicitly enabled:

```powershell
npm run bench:run -- --mode full --scenario scan --ocr-pages 1000 --timeout-minutes 180 --output test-results/performance/full-scan
npm run bench:run -- --mode full --scenario mixed --ocr-pages 1000 --timeout-minutes 180 --output test-results/performance/full-mixed
```

To exercise the real provider, configure `LLM_PROVIDER=openai`, `LLM_API_KEY`,
`LLM_MODEL`, `LLM_CONCURRENCY`, token limits, timeout, current input/output prices,
`LLM_RUN_BUDGET_USD` and `LLM_DAILY_BUDGET_USD` in the private environment. Positive
prices and budgets are mandatory; estimates are not billing records. Then run:

```powershell
npm run bench:run -- --mode full --allow-live-llm --scenario scan --ocr-pages 1000 --timeout-minutes 180 --output test-results/performance/full-scan-llm
```

Live mode permits only a **single document workload per invocation**, then starts
one durable invoice-extraction job through the real API after normalization. This
keeps the existing per-extraction spending budget applicable to the entire invocation;
the organization daily budget also applies across invocations. Budget exhaustion,
provider refusal and truncation remain visible job outcomes. Capture token usage,
reserved/charged estimates and model/prompt/schema versions from the persisted call
ledger. An uncredentialed run cannot establish live provider concurrency or spending
behavior. Ordinary tests of those guards are separate deterministic evidence.

## Measurements and interpretation

`report.json` and `report.md` are checkpoints, finalized even after caught failures.
Fresh output directories preserve before/after configurations and results. Source
manifests contain page counts, byte sizes and SHA-256. Case files retain API latency,
service resources, and persisted progress as JSONL; `stages.json` enriches the report
from immutable attempts. `children.jsonl` is optional live process observation.

Stage telemetry is an optional `timingsMs` extension of the private v2 response,
stored in the existing attempt `metrics` JSON; it needs no database migration.
Deploy matching worker and processor images together: older strict response
validators do not recognize the new field. A manual, zero-provider-cost workflow
is available in `.github/workflows/performance.yml`; it does not run on every PR.

| Measurement        | Definition and limitation                                                                                                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Case duration      | Upload start through terminal job observation and telemetry shutdown; excludes profile deployment/generation. Job duration separately uses persisted created/finished timestamps.                                                                                                                               |
| Queue wait         | Job creation → first claim; also per-unit creation → first claim distribution, including unscheduled backlog. This is separate from attempt execution.                                                                                                                                                          |
| Stages             | Discovery and processing attempt durations, including failed attempts. Successful v2 responses additionally persist source/cache/lock time, sandbox execution (imports, digital extraction or OCR), artifact upload and Python total. These overlap across units; cumulative work is not wall time.             |
| Pages/minute       | Successful PDF page units / job elapsed minutes, including queue time. Discovery is excluded from the numerator. Not comparable across file types/OCR fractions.                                                                                                                                                |
| Memory             | 3-second cgroup `memory.current` samples per service include cache and are lower bounds on interval peaks. `memory.peak` is container-lifetime high-water, potentially including earlier cases. Child-tree observations separately sample sandbox/Tesseract RSS. Neither is a claim about every transient peak. |
| CPU                | Delta cgroup `usage_usec` / elapsed sample time, 100% = one core. Counter resets/outages must be treated as separate segments; an interrupted-service whole-case average is not a steady-state measurement.                                                                                                     |
| Failures/retries   | Persisted attempt statuses/error codes; retries = attempt count minus units with an attempt. Failed units remain in denominators and reports.                                                                                                                                                                   |
| DB impact          | Global database size and `pg_stat_database` counters before/after (background activity caveat), plus scoped units, attempts, artifacts and artifact bytes. Not disk IOPS/WAL amplification measurement.                                                                                                         |
| Object impact      | Version and byte totals under benchmark document prefixes, including originals and historical artifacts. Not bucket-wide disk use or S3 request billing.                                                                                                                                                        |
| API responsiveness | Authorized list/detail probes while processing; nearest-rank p50/p95/max and all non-200/timeouts. Initial local target p95 ≤1,000 ms and zero probe errors; an engineering target, not a production SLO.                                                                                                       |
| LLM                | Stored usage and estimated charges when live mode runs; billed cost stays unavailable. Default has exactly zero calls.                                                                                                                                                                                          |

Compare the same source hash and case configuration before/after a targeted change.
Do not discard a partial baseline or divide elapsed time by all discovered pages
when some failed. Synthetic repetitions, one small scanned document, or one laptop
run cannot establish representative financial accuracy, full-scale OCR capacity,
production daily throughput, multi-tenant fairness or sustained production latency.

Official references checked for this implementation: Python 3.12
[asyncio synchronization](https://docs.python.org/3.12/library/asyncio-sync.html)
(single-event-loop locks/semaphores) and Docker
[runtime metrics](https://docs.docker.com/engine/containers/runmetrics/)
(cgroup metrics and CPU accounting). Existing locked dependencies are reused;
no new runtime library/version was selected.
