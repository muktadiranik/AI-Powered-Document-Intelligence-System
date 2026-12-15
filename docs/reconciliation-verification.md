# Reconciliation verification

Executed locally on 2026-12-13 (Asia/Dhaka) in the existing Windows workspace with
Docker Desktop Linux services. Existing repository work and database history were
preserved. No applicable `AGENTS.md` or Git metadata was found. Existing dependency
versions were retained.

| Check                         | Actual result                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`               | Passed Prisma generation, TypeScript, ESLint, Prettier, **133 tests** across eight files, and the production Vite build.                                                                                                                                                                                   |
| Focused module tests          | **19 cases** cover reordered/repeated amounts, normalized/original identifiers, missing records, fuzzy ambiguity, duplicates, decimal tolerances, explicit dated FX, dates/invalid values, reordered/different lines, fallback/aggregation, overlapping sources and spreadsheet mappings/formulas/locales. |
| Migration 007                 | Applied successfully without a database reset; profile/binding/invalidation tenant guards and immutable history were installed.                                                                                                                                                                            |
| `npm run test:reconciliation` | Passed six assertion groups through actual API/storage/BullMQ/PostgreSQL, completed at **2026-12-13 10:32:25 UTC**.                                                                                                                                                                                        |

Actual acceptance coverage:

- Real PDF processing, then PDF-to-PDF comparison of controlled extraction versions
  grounded in those PDF text blocks and page boxes.
- PDF-to-XLSX, XLS and CSV comparisons using actual raw-processing artifacts,
  reordered headers/records, explicit sheet 2 for workbooks and cell-level evidence.
  A counterpart record missing from the left source was reported independently.
- Immutable profile registration, same-key job replay, three repeated queue
  deliveries without additional result rows, organization/role isolation and
  rejection of attempts to mutate reconciliation history.
- Appended header corrections marking dependent jobs stale, hiding verified
  totals, preserving prior results and recalculating into a new linked history.
- Database lease expiry/recovery, rejected stale commits, and correction during
  running work preventing old calculations from exposing fresh verified totals.

The machine-readable report is `test-results/reconciliation-acceptance.json`.
After the reconciliation checks, the existing `npm run test:integration` passed all
nine infrastructure assertion groups. All seven long-running Compose services
were healthy, and the historical test-job retry loop had stopped.
No provider was called. The existing tiny PDF is deliberately incomplete; the
acceptance profile makes unavailable fields optional and disables absent lines.
Line matching, differences and aggregation are exercised by focused engine tests,
not claimed as an end-to-end extraction accuracy measurement.

Three real spreadsheet fixtures and a preserving generator were added under
`tests/fixtures/reconciliation`. The first generator attempt encountered the host
sandbox's UV interpreter-cache write restriction; the existing locked virtual
environment interpreter generated them successfully without dependency changes.
An initial tools type check found an overly narrow fixture dictionary assertion;
that was corrected before the passing full check.

Worker diagnostics also exposed a historical malformed `integration-no-network`
reservation fixture from an earlier development check, with a 12-place display
budget rejected by its eight-place policy schema. That identified test job was
cancelled through the existing audited application service. Its document, call
ledger and history were retained; no user source was deleted or repaired.

These results do not establish reconciliation precision/recall, correctness of
human overrides, exhaustive fuzzy matching, currency-source authenticity, or
1,000-page/big-batch throughput and peak memory. Engineering caps and deliberate
unsupported cases are documented in the [module guide](reconciliation.md).
Python processing code was unchanged; its previous suite was not rerun. CI includes
the new acceptance command, but remote CI was not run because no Git remote exists.
