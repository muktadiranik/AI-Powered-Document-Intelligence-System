# Testing and evaluation verification

Executed on 2026-12-13 in the existing Windows workspace and Docker Desktop Linux stack. No applicable `AGENTS.md` or Git metadata was present. Existing documents, local secrets, volumes and immutable extraction/correction histories were preserved. Test records remain explicitly synthetic. CI configuration was updated; no hosted CI execution is claimed.

## Executed checks

| Check                                         | Actual result                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check`                               | Passed Prisma generation, all workspace/tool TypeScript checks, ESLint, Prettier, unit/component tests and production Vite build.                                                                                                                                                                                                                                                                                                                            |
| Final `npm test`                              | **167 passed, one skipped, across 12 files/projects**. The skipped test is the optional live provider. Includes four React Testing Library component cases and 25 scoring/dataset-policy cases in addition to existing Node/Supertest coverage. The earlier full system run retained its original 163-pass snapshot; four later scoring edge cases were verified by the final Vitest run.                                                                    |
| `npm run python:check`                        | Ruff checks/format, strict source mypy and pytest passed: **40 passed, one skipped**. The skip is real OCR on the Windows host, where Tesseract is unavailable. The corrupt-TIFF warning is expected fixture behavior.                                                                                                                                                                                                                                       |
| `npm run test:system -- --with-services`      | **15 executed stages passed, zero failed, three not run**. Includes real-format/OCR adapters, fake-provider invoice orchestration, financial and reconciliation suites, real Supertest API checks, worker SIGKILL/duplicate delivery/partial recovery, all nine production browser workflows, real dependency outages/restoration and development evaluation. Configuration/restoration stages are included in the 15; this is not a claim of 15 test cases. |
| Dataset reproducibility                       | `eval:fixtures` regenerated identical frozen sources/labels; `eval:validate` verified all source checksums, split guards and versioned JSON/runtime contracts. All five new PDF pages were rendered with Poppler and visually inspected.                                                                                                                                                                                                                     |
| Optional prediction capture / offline scoring | Disabled provider capture produced **13 explicit not-run rows**, zero attempted model calls. Offline `eval:score` retained `not_run` metrics and gold denominators, including separate invoice/receipt cohorts, without repeating processing.                                                                                                                                                                                                                |
| Final environment                             | API, worker, private processor, PostgreSQL, Redis, MinIO and production web all healthy. Fake-provider overlays removed; normal LLM/embedding configuration disabled.                                                                                                                                                                                                                                                                                        |

Full system artifacts: [JSON](../test-results/system/2026-12-13T15-42-20-577Z/results.json), [human report](../test-results/system/2026-12-13T15-42-20-577Z/report.md), with runner/JUnit and per-stage logs in the same directory. These generated artifacts are intentionally Git-ignored; this document preserves the measured summary and reproducible commands.

## Labeled data and measured scope

Dataset `synthetic-diagnostics/1.0.0`, manifest SHA-256 `08547b850870456e1687893290927545b1f7485981dd32324234a2b24075a88e`:

- 15 synthetic source files: 13 development, two distinct held-out diagnostics.
- All PDF, JPEG, PNG, TIFF, XLSX, XLS and CSV formats covered in development.
- Development has six documents with complete invoice labels, seven labeled invoices and four transcript-bearing units. Other files explicitly lack adjudicated invoice labels and remain in processing outcomes.
- No independently adjudicated representative business sources or independent human annotation reviews are available. OCR variants share an underlying synthetic source family; they are not four independent business samples.

The measured development run started at `2026-12-13T15:53:20.328Z`. Its actual processing window was **92.647 seconds**, serial document concurrency one, polling 250 ms. This measures normalization jobs through Express, durable workers, Python and object storage; it is not complete financial extraction or live-model performance.

| Metric                                   | Actual development observation                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| Normalization full success               | 11/13 (84.62%)                                                                             |
| Partial success                          | 0/13; partial-page retention was separately exercised successfully by the acceptance suite |
| Failure                                  | 2/13 (15.38%): corrupted PDF and password-protected PDF, both expected rejections          |
| Expected normalization outcome agreement | 13/13; expected rejections are retained in the failure denominator                         |
| Queue waiting p50 / p95                  | 1,203 / 2,199 ms, 13 timed jobs                                                            |
| Processing wall p50 / p95                | 3,821 / 15,761 ms, 13 timed jobs                                                           |
| Upload-to-observed-finish p50 / p95      | 5,947.23 / 16,429.75 ms, 13 attempted documents; includes client polling                   |
| Attempted / succeeded throughput         | 0.14032 / 0.11873 documents/second in this small warm serial synthetic workload            |
| OCR CER                                  | 0 character edits / 684 gold characters, across four actual-OCR transcript units           |
| OCR WER                                  | 0 word edits / 96 gold words, same correlated synthetic units                              |
| Sampled container peaks                  | API approximately 201.9 MiB; worker 220.9 MiB; processor 186.7 MiB, from 30 Docker samples |

Memory figures inherit Docker CLI rounding and are lower bounds on true peaks. Samples include shared background work, have a one-second configured pause plus variable command latency, and cover those three containers only. They are not isolated per-process RSS or a memory bound for 1,000-page PDFs. The generated reports include an audited methodology clarification replacing an initial nominal “approximately 2s” sampling description; numerical observations were unchanged. An earlier development attempt recorded memory telemetry as **not_run** because the Compose stats command accepted only one service; the corrected sampler resolves explicit container IDs and uses Docker stats.

Hardware/software recorded by the actual run: Windows `10.0.26300`, Intel Core i7-8750H at 2.20 GHz, 12 logical CPUs, host RAM 34,203,754,496 bytes; host Node `v26.12.0`. The Linux processor reported Python `3.12.16`, Tesseract `5.3.0`, pandas `3.1.2`, openpyxl `3.1.5`, xlrd `2.0.2`, Pillow `13.0.0`, pdfplumber `0.11.11`, pypdfium2 `5.15.2`, FastAPI `0.168.0`. Both English and orientation trained-data hashes, package/Python lock hashes and actual container image IDs are retained in JSON. Processor limits were 2 GiB, two CPUs and 64 PIDs; API/worker each had 1 GiB container limits. Host RAM is not treated as the container memory allowance.

Development artifacts: [JSON](../test-results/evaluation/2026-12-13T15-53-20-328Z-06e79eae/results.json), [human report](../test-results/evaluation/2026-12-13T15-53-20-328Z-06e79eae/report.md), plus per-source IR/attempt/policy observations in the same directory.

## Held-out diagnostic and deterministic rules

The separately invoked held-out normalization run used a distinct two-page credit-note PDF and a distinct CSV receipt: **2/2 succeeded**, no partial/failed jobs, in a 14.433-second processing window. Queue p50/p95 was 512/1,019 ms; processing wall p50/p95 4,329/7,446 ms. Neither source has an OCR transcript, so CER/WER have zero denominators and null values, not “0% error.” No model extraction was attempted. These public synthetic diagnostics are not a blinded representative business benchmark.

Held-out artifacts: [JSON](../test-results/evaluation/2026-12-13T15-55-45-450Z-64621c51/results.json), [human report](../test-results/evaluation/2026-12-13T15-55-45-450Z-64621c51/report.md).

The independent rule annotations were evaluated against the actual shared production engines:

| Diagnostic                             | Actual result / denominator                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| Declared FIN.TOTAL outcomes            | 6/6 correct outcomes; flag detection TP=3, FP=0, FN=0; precision/recall 3/3 each           |
| Exact/fuzzy duplicate candidate types  | Four annotated pair cases; TP=2, FP=0, FN=0; precision/recall 2/2 each                     |
| Reconciliation outcomes                | Four annotated result groups correctly classified; TP=4, FP=0, FN=0                        |
| Verified pair links                    | TP=2, FP=0, FN=0; includes one equal and one conflicting-total pair                        |
| Verified equality / mismatch detection | One true positive each, no false positives or false negatives in these tiny declared cases |
| Ambiguous result rate                  | 1/4 result groups (25%); the duplicate-row case is expected to remain unresolved           |

These numbers test narrowly scoped deterministic behavior on synthetic labels. They do not estimate production validation/reconciliation precision, extraction quality or financial correctness over an unseen business corpus.

## Explicitly not run

- Live LLM adapter and worker-backed dataset quality: no explicit live opt-in/credentials/pricing configuration available; no billable model requests sent.
- Per-field model accuracy, missing-value accuracy, unsupported-value/hallucination rate, model line-item PRF and model invoice-boundary quality: implementation and scorer tests exist, but no actual model prediction set was supplied. Scores are null/not-run, with labeled slot counts retained.
- Representative business-data evaluation and independently adjudicated gold quality: no such dataset supplied.
- Actual provider usage, model cost or billed charges: unavailable; fake transport assertions do not substitute for billing observations.
- Windows-host real OCR: Tesseract missing. Actual Linux OCR executed through the service in adapter and measurement runs.
- Full 1,000-page processing performance/peak memory and statistically justified production throughput: not run. The successful cancellation/discovery fault test is not such a benchmark.
- Hosted CI execution, comprehensive security review and accessibility certification: not claimed.

Reproduce with the [testing/evaluation commands and policy](testing-and-evaluation.md). The implementation retains versioned schemas, source hashes, raw observations, zero-denominator nulls and failed documents rather than presenting unavailable checks as successes.
