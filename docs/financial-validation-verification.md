# Financial-validation verification

Executed locally on 2026-12-13 (Asia/Dhaka), using the existing Windows workspace
and Docker Desktop Linux services. Existing work, document data and extraction
history were preserved. No applicable `AGENTS.md` or Git metadata was present.

| Check                    | Actual outcome                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check`          | Passed Prisma generation, all TypeScript checks, ESLint, Prettier, **114 Node tests** and the production Vite build.                                                                                                                                                                                                                 |
| Focused financial tests  | **47 cases** cover exclusive/inclusive/zero tax, net/gross conversion, signed credits, line/document discounts, charges, rounding adjustments, per-line versus aggregate rounding, component/base rounding policies, currency precision, tolerances, missing evidence, invalid values, unsupported methods and duplicate candidates. |
| Migration                | Sixth versioned migration applied successfully without resetting PostgreSQL; local memberships remained available.                                                                                                                                                                                                                   |
| `npm run test:invoices`  | Real CSV upload, private Python IR, verified storage artifact, durable worker execution and FAKE extraction produced invoices with automatic deterministic findings. Absent conventions produced `insufficient_evidence`; no inferred arithmetic pass. Final run completed at 2026-12-13 09:59:06 UTC.                               |
| `npm run test:financial` | Passed six assertion groups against PostgreSQL: baseline abstention, idempotency, policy conflict/RLS/evidence/role guards, audited supplier resolution and rejected extraction edits, controlled exact duplicate candidates with both records retained, unchanged source history. Completed at 2026-12-13 10:01:43 UTC.             |

Actual reports are `test-results/invoice-acceptance.json` and
`test-results/financial-acceptance.json`. The latter recorded 22 baseline findings
for its selected extraction and verified an exact candidate in controlled relational
fixtures. No remote provider call was made by deterministic validation. The fake
provider is used only to supply the extraction path's synthetic observations.

The eight built-in currency precisions were independently read from SIX's official
current currency XML: BDT/EUR/GBP/USD 2, BHD/KWD 3, JPY 0, CLF 4. The official
website and Decimal.js API were checked; no dependency change was needed.

The first lint run identified a type-only Prisma import and an unused type; those
were fixed before the complete passing check. No production arithmetic fixture
failed during the focused checks. Development refined the explicit quantity-unit,
rounding-stage and component/base-rounding requirements before integration.
The final replay regression verifies that an existing key retains its original
assessment snapshot even after a later reviewed assessment; only new keys use the
latest reviewed facts.

This is deterministic rule and persistence verification, not tax-law certification
or a measurement of OCR/LLM field accuracy. No duplicate precision/recall,
jurisdictional tax coverage, exhaustive historical fuzzy matching or large-invoice
throughput is claimed. Supplier names alone remain weak identity. Missing
conventions, packed pricing, unsupported compound taxes and uncertain completeness
remain review cases. The current shared review-fact service has no public editing
UI or endpoint. See [operation, policies and limits](financial-validation.md).

After restoring the default provider-disabled configuration, the existing infrastructure integration suite passed all nine assertion groups and all seven long-running services were healthy. Finding counts depend on the local candidate history.

Python adapters were unchanged, so their previous test suite was not rerun for
this Node-only change. Remote CI was configured but not executed; the workspace
has no Git repository/remote.
