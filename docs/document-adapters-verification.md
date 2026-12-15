# Document-adapter verification

Executed locally on 2026-12-12 (Asia/Dhaka), using Windows host tooling and Docker
Desktop Linux containers. See [adapter operation and limitations](document-adapters.md).
No customer corpus or held-out accuracy evaluation was supplied or inferred.

## Checks actually executed

| Check                                             | Actual result                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                   | Passed generation, TypeScript checking, ESLint, Prettier, **41 Node tests** and the production Vite build.                                                                                                                                                                                                                                                       |
| `npm run python:check`                            | Passed Ruff, formatting, strict mypy for **15 source files**, and **37 pytest tests** (21 new adapter cases plus 16 existing cases). No OCR result is inferred from these host-only tests.                                                                                                                                                                       |
| `npm run test:adapters`                           | Passed the real upload → persisted job/unit → BullMQ → private Python subprocess → actual Tesseract → versioned artifact → validated Node commit flow across **15 synthetic inputs**.                                                                                                                                                                            |
| `npm run test:processing`                         | Passed all ten existing assertion groups with the new adapters: seven formats, independent corruption, duplicate delivery, organization isolation, page/byte admission limits, partial success, failed-unit/full reprocessing, bounded retries/backoff, cancellation, SIGKILL recovery and orphan cleanup. Final completion recorded at 2026-12-12 17:04:38 UTC. |
| `npm run test:e2e`                                | **Two Chromium tests passed**, including a real mixed upload and artifact inspection through the web interface.                                                                                                                                                                                                                                                  |
| `scripts/sandbox-check.py` inside the final image | All eight actual network/filesystem/memory/CPU/output enforcement checks passed after enabling OCR subprocess stdio.                                                                                                                                                                                                                                             |
| Compose startup and migration service             | Rebuilt successfully; existing migrations remained applied without a database reset. All seven long-running services were healthy after fault-test restoration.                                                                                                                                                                                                  |

The OCR integration report is `test-results/adapter-acceptance.json`. It checks
actual engine/version metadata, expected synthetic invoice tokens and mapped boxes,
not a mocked response. PNG/JPG and text-bearing TIFF frames returned observed OCR
words. Four-page mixed PDF observations contain both digital and OCR blocks, plus
an explicitly blank page. Rotated PDF/PNG and skewed PNG preserve mapped source
coordinates. The overlapping-layer fixture returns exactly one `INV-DIG-1001`
token. The very low-contrast fixture returns no OCR text and an unreadable warning.
Password/damaged PDFs fail explicitly; the oversized middle page fixture preserves
the two successful pages with `partially_succeeded`.

Spreadsheet fixtures verify sheet/cell provenance, raw/storage values, merge
anchors, blank/repeated rows, explicit CP1252 and BOM UTF-16, delimiter handling,
locale/date ambiguity, absent/stale formula caches, BIFF8 text/tokens, XLSX array
formulas, ignored external-link members and rejected macro members. A deliberately
incorrect worksheet dimension does not hide actual rows/columns. Numeric values
are strings in the IR, and no invoices are inferred from raw tables.

There are **28 additional source fixtures** under `tests/fixtures/adapters`, with
a generator and coverage matrix. The digital table PDF was rendered and visually
inspected, as was the text-bearing image source. Damaged TIFF intentionally emits
one native Pillow warning during its rejection test; that warning is not a test
failure or a successful extraction claim.

## Benchmark runner verification

The following eight-page smoke run executed the separately runnable benchmark in
the production Linux image using one worker and a generated mixed digital/scanned
PDF. The source hash is
`d880045663821bf5ca5db86c9d10ef1429d6ea3d652b8ef84a94b13a0edcc53b`.

| Recorded quantity                       | Actual observation                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Source bytes                            | 37,179                                                                                                      |
| Pages discovered / executed             | 8 / 8                                                                                                       |
| Outcomes                                | 8 succeeded, 0 failed                                                                                       |
| Observed OCR words                      | 52                                                                                                          |
| Wall time                               | 17.082754358 seconds                                                                                        |
| Maximum sampled per-unit child-tree RSS | 150,839,296 bytes                                                                                           |
| RSS interval                            | 50 ms                                                                                                       |
| Runtime                                 | Python 3.12.16; PDFium/pypdfium2 5.15.2, pdfplumber 0.11.11, Pillow 13.0.0, NumPy 2.5.5 and Tesseract 5.3.0 |

Actual artifacts are `test-results/pdf-benchmark-smoke.json` and its sibling
`.pages.jsonl`. The run used the Compose image's 2 GiB container memory/2 CPU
configuration, with a 1 GiB per-child address-space limit and a 30-second unit
deadline. Other local services were present; this was not an isolated hardware
capacity experiment. RSS samples include OCR descendants, may double-count shared
pages, exclude supervisor/source-cache/container totals, and can miss short peaks.
Wall time includes source generation, hashing, probing and page execution.

**A complete 1,000-page benchmark was not run.** The supplied command in the
[benchmark guide](document-adapters.md#separately-runnable-large-pdf-benchmark)
generates or accepts a large source and writes actual per-page outcomes. The
existing 1,000-page discovery/cancellation regression establishes neither full
extraction throughput nor full-document peak memory. No extrapolated performance,
financial accuracy or cost figures are claimed.

## Failures resolved and remaining limits

The first actual OCR integration found that a rotated PNG's OSD confidence was
4.97, below the original threshold of 5. The initial run returned poor-orientation
observations and failed the expected-token assertion. The threshold is now an
explicit configurable policy, defaulting to 3; subsequent rotated-image checks
passed with source-coordinate transforms. Native confidence is not calibrated
accuracy. Very low-contrast input is conservatively withheld with warnings.

The cached-formula fixture initially contained no cache because its XML used the
`<v />` spelling; the generator/fixture were corrected and actual cached-value
tests passed. pypdf 7 requires attaching pages to a writer before merging; fixture
generation was updated to that official API. Native PDFium page objects require
explicit close handling; fixtures and adapters now close them correctly.

Restricted agent-network execution could not refresh Hatchling metadata from
PyPI. The dependency sync passed with network access, after which all checks ran.
Windows TestClient checks require local loopback access, and native parser
execution remains intentionally confined to Linux containers. There is no remaining
blocker for the listed local checks. CI includes the real OCR test but has not run
on GitHub because this workspace has no Git repository/remote.

Important scope limits remain explicit: supported formula decompilation targets
BIFF8, unsupported formula text retains raw tokens, caches cannot be proven fresh,
locale/date conversion is conservative, scanned-table reconstruction is not
inferred, and wide/long-cell chunks can fail their output budget. PDF tree traversal,
XLS sheet loading and XLSX shared strings are bounded by process/container limits,
not a claim of constant memory for every format. OCR/financial accuracy, representative
large-file capacity, throughput, cost, invoice interpretation and held-out quality
evaluation remain unmeasured or subsequent work.
