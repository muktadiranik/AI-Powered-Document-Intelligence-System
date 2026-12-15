# Performance verification — 2026-12-14

These are actual local measurements of synthetic stress inputs, not accuracy
evidence or a production capacity estimate. The complete protocol, commands and
metric definitions are in [performance-benchmark.md](performance-benchmark.md).
The measured 1,000-page file contained simple repeated digital text and was only
340,223 bytes. Production PDFs with large scans, complex tables, damaged objects
or many distinct invoices can behave very differently.

## Environment and retained evidence

Windows 10.0.26300 host, Intel Core i7-8750H, 12 logical CPUs, approximately 32 GiB
RAM. Docker Desktop 29.8.2 reported 12 CPUs and 16,692,027,392 bytes VM memory,
Linux 6.18.58.1-microsoft-standard-WSL2, x86_64. The processor container was limited
to two CPUs, 2 GiB memory and 64 PIDs. API/worker each had a 1 GiB memory limit.
Host Node was 26.12.0; container Node was 24.24.0; Python was 3.12.16,
pdfplumber 0.11.11, pypdfium2 5.15.2, Pillow 13.0.0 and Tesseract 5.3.0.
OCR used automatic detection, English, 200 DPI and the persisted preprocessing
configuration. Existing dependencies and lockfiles were reused.

The main suite ran from approximately 14:03 to 14:35 Asia/Dhaka (08:03–08:35 UTC).
Static verification also ran on the host during parts of this session; the machine
was not a dedicated, otherwise idle laboratory host. No business workload was
queued at startup. No live LLM or embedding calls were enabled.

Retained, reviewable snapshots:

- [Original baseline](benchmarks/2026-12-14/baseline-sweep.report.json) and
  [baseline configuration/stages](benchmarks/2026-12-14/baseline-sweep.stages.json).
- [Complete main measurements](benchmarks/2026-12-14/after-capacity.report.json) and
  [durable stage timing, OCR artifacts and memory windows](benchmarks/2026-12-14/after-capacity.stages.json).
- [Image IDs and container limits](benchmarks/2026-12-14/deployment.json),
  [Docker VM](benchmarks/2026-12-14/docker-host.json),
  [lockfile hashes](benchmarks/2026-12-14/lockfiles.json), and saved before/after
  Compose profiles in the adjacent profile directories.

Raw API, progress, cgroup and child-process JSONL, generated source PDFs and
checkpoint Markdown reports remain in `test-results/performance/`. The source
manifests record SHA-256, byte size and page count; the generator is reproducible.
Every reported failure and partial outcome remains in these records.

## Completed workloads

Case duration includes upload, processing, terminal polling and telemetry shutdown;
profile deployment and source generation are excluded. Page rates use persisted
job duration, including queue time. Each row is a single trial.

| Workload                                              | Actual outcome                                                  | Case seconds | API p95 ms | Sampled processor peak MiB |
| ----------------------------------------------------- | --------------------------------------------------------------- | -----------: | ---------: | -------------------------: |
| 16 digital pages, worker concurrency 1                | 16/16 successful                                                |        41.18 |      57.98 |                     146.57 |
| Same file, worker concurrency 2                       | 16/16 successful                                                |        23.67 |      38.88 |                     166.72 |
| **1,000 digital pages**, workers/processor slots 2    | **1,000/1,000 successful; zero retries**                        | **1,530.64** |  **34.98** |                 **197.71** |
| 16 scanned PDF pages, real OCR                        | 16/16 successful                                                |        41.53 |      62.20 |                     281.21 |
| 16 mixed PDF pages                                    | 8 digital + 8 scanned pages successful                          |        30.26 |      26.52 |                     193.41 |
| Eight-file mixed batch, uploads 2/workers 2           | Seven valid formats succeeded; corrupt PDF failed independently |        23.46 |      24.85 |                     181.26 |
| 24 mixed pages, worker SIGKILL/restart                | All pages recovered; two `WORKER_LOST` attempts                 |       102.85 |      38.26 |                     227.42 |
| Three pages, oversized middle page, failed-unit retry | Two successful pages retained; invalid page still failed        |        13.38 |      27.75 |                     125.58 |
| 1,001-page input against 1,000-page limit             | Explicit `LIMIT_EXCEEDED`                                       |         6.83 |      39.61 |                     104.59 |

The mixed batch actually exercised PDF, JPG, PNG, two-frame TIFF, two-sheet XLSX,
XLS and CSV. OCR artifact inspection found 208 OCR word blocks across the 16-page
scanned PDF, and 104 OCR plus 64 digital word blocks across the mixed PDF. The
observer also sampled live Tesseract processes. These establish real adapter/OCR
execution, not text accuracy.

Additional batch runs completed around 14:36–14:39 Asia/Dhaka. All retained seven
successful documents and the expected corrupt-document failure, with zero retries:

| Concurrent uploads | Worker concurrency | Processor slots | Case seconds | API p95 ms |
| ------------------ | ------------------ | --------------- | -----------: | ---------: |
| 1                  | 2                  | 2               |        20.81 |      41.93 |
| 2                  | 2                  | 2               |        23.46 |      24.85 |
| 4                  | 2                  | 2               |        20.81 |      53.51 |
| 4                  | 4                  | 2               |        30.47 |      44.01 |

The first three hold worker capacity fixed. These small files provide no evidence
that concurrent uploads improve overall processing time. The fourth also changes
worker concurrency and must not be used to attribute a difference solely to uploads.
One trial per setting cannot establish the optimal setting. Retained reports:
[uploads 1](benchmarks/2026-12-14/batch-uploads-1.report.json),
[uploads 4/workers 2](benchmarks/2026-12-14/batch-uploads-4-fixed-workers-2.report.json),
[uploads 4/workers 4](benchmarks/2026-12-14/batch-uploads-4.report.json).

The 1,000-page job lasted **1,526.831 seconds**, or **39.297 successful pages/minute**.
It persisted 1,001 units, attempts and artifacts: 1,000 pages plus discovery.
Initial queue wait was 1.314 seconds. Per-unit creation-to-first-claim p50/p95 were
798.704/1,440.634 seconds: late pages waited behind earlier pages in this bounded
single-document schedule. Processing-attempt p50/p95 were 2.873/4.059 seconds.
Python processing-stage p95 was 119.05 ms for source/cache/client preparation,
3,909.23 ms for sandbox execution, and 72.18 ms for artifact upload. Sandbox time
includes imports and extraction; those subcomponents were not separately profiled.

## Memory, CPU and infrastructure impact

For the 1,000-page run, the service sampler recorded:

| Service          | Sampled peak cgroup MiB | Average CPU, one core = 100% |
| ---------------- | ----------------------: | ---------------------------: |
| Express API      |                  205.13 |                       11.47% |
| Node worker      |                  214.89 |                       15.17% |
| Python processor |                  197.71 |                      192.21% |
| PostgreSQL       |                   89.21 |                        9.53% |
| Redis            |                   17.00 |                        4.54% |
| MinIO            |                  186.23 |                        7.52% |

Memory includes cache and instrumentation. These three-second samples are lower
bounds on transient peaks, not RSS or proof of a universal memory ceiling. The
processor's container-lifetime `memory.peak` at the end was 217,923,584 bytes
(207.83 MiB). Separate child-observer samples reached 202.39 MiB during the digital
case; differing sample times explain the higher sampled value. The static web
server was outside the service-resource sampling set.

Processor sampled peaks in successive progress quartiles were **197.71, 189.95,
191.02 and 193.84 MiB**. The observer recorded at most two sandbox children; every
observed request handled one page. Successful artifacts from the first and last
pages remained digital text. Memory did not grow with accumulated completed page
rasters in this trial. The implementation renders a selected page only when OCR
is needed, closes its bitmap and exits that unit's sandbox. The scanned trial
also stayed at two sandbox children, but it had 16 pages: this is **not a measured
1,000-page OCR memory result**.

The digital run produced 1,002 object versions totaling 3,001,075 bytes under its
document prefix: original plus processing artifacts. Global database size changed
from 32,216,755 to 37,189,299 bytes (+4,972,544); tuple counters changed by +6,837
inserts, +13,047 updates and +815 deletes. Block reads increased by 755 and hits by
1,664,575; temporary bytes stayed zero. These are global counters with background
activity, not isolated per-document physical I/O or WAL measurements.

All 1,979 dedicated authorized list/detail probes during the large run returned
200: p50 13.14 ms, p95 34.98 ms, maximum 115.51 ms. Every main-suite case met the
declared local p95 ≤1,000 ms/zero-error target. This probe load does not establish
maximum API concurrency or a production SLO.

## Bottleneck, targeted improvement and recovery evidence

The original two-worker/two-permit baseline exposed Python's hard-coded one-unit
capacity: nine of sixteen pages succeeded, seven exhausted busy-response retries,
with 27 failed attempts. The normal one-slot configuration had succeeded; this
failure appeared when attempting to increase concurrency. That partial baseline
has been preserved rather than presented as a full-success throughput result.

Python now supports validated one/two-unit capacity. The benchmark matches worker
permits to that capacity, lowers per-unit address-space limits to 512 MiB and the
source cache to 128 MiB for two slots, and protects shared cache downloads with a
lock and active-source pins. Configuration rejects aggregate child/cache budgets
without sufficient headroom. The same 5,821-byte pilot PDF/hash then completed all
sixteen pages with two workers, seventeen total attempts and zero retries. Its
persisted job rate was 45.48 pages/minute; the original successful one-worker
baseline was 22.79 pages/minute. Configurations differ intentionally and each has
only one trial; this is not a statistical speedup estimate. The longer 1,000-page
measurement is reported separately above.

The processor used approximately its two-CPU allocation in the long run. Its
sandbox stage dominated measured processing time. Further parser/startup profiling,
fairness and sustained-load work remain; no claim of optimal concurrency is made.

The interruption drill preserved three already committed units' attempt/artifact
IDs, recorded two lost attempts, then finished with 25 artifacts for 25 units.
Five replayed deliveries created no new attempts or artifacts. The partial-input
drill retained its two valid page results across failed-unit retry; the invalid
page generated two explicit failed attempts and remained unresolved. Persisted
progress arithmetic was checked on every sampled response. Successful pages were
never silently repaired, discarded or counted twice.

## Checks and limits of this verification

- `npm run check`: type checking, ESLint, Prettier, **171 tests passed**, one
  credentialed live-provider test skipped, production web build passed.
- `npm run python:check`: Ruff, strict mypy on 17 source files including benchmark
  utilities, **43 tests passed**, one host OCR test skipped because Windows lacks
  Tesseract. Real OCR ran in the Linux benchmark service as described above.
- Safe mode rejected `--ocr-pages 1000` before deployment (expected nonzero exit).
  Capacity/cache tests cover bounded slots, aggregate memory rejection, pinned
  source protection and one download for concurrent identical sources.
- Default benchmark profiles made **zero LLM calls**. Live provider concurrency,
  tokens, spending and billed cost are **not run/not measured**: credentials,
  model and positive pricing/budgets were not configured for a live run. The full
  mode explicitly requires them and records the real call ledger when used.
- Full 1,000-page scanned/mixed OCR trials were **not run** under the selected safe
  profile. Full OCR commands are provided separately. No representative business
  dataset, extraction accuracy, multi-tenant sustained load, large byte-size PDF,
  S3 request billing, disk IOPS or production daily-throughput claim follows.
- The opt-in CI performance workflow was added; remote CI was not executed here.

All benchmark-created documents and history were retained. Original application
configuration was restored after each completed invocation.

After rebuilding the final aggregate-memory guard, a further two-slot mixed-batch
[smoke run](benchmarks/2026-12-14/final-capacity-guard-smoke.report.json) completed
in 28.90 seconds with seven valid formats successful and the expected corrupt PDF
failure. This verifies startup with the final guard; it is separate from the
earlier timed matrix. Final checks found all seven containers healthy, API/worker
readiness and the web root returned 200, and the web API proxy returned the expected
401 for an unauthenticated request. Processor defaults were restored to one slot,
1 GiB per-unit address space, 512 MiB source cache and a 1.75 GiB aggregate budget.
