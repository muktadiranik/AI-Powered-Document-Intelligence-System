# PDF-to-Excel browser workflow verification

Reviewed on 17 December 2026 using the current React/Vite build, a real Express
instance, and the running Docker PostgreSQL, Redis/BullMQ, MinIO and Python
processor. Invoice extraction called the configured OpenAI `gpt-6-luna` provider.
All sources were small, explicitly synthetic fixtures.

## Scope and findings

The main browser workflow completed: multi-file upload, persisted processing,
live extraction, explicit PDF-version selection, Excel sheet-2/header selection,
column mapping, asynchronous reconciliation, source-evidence navigation, audited
revision, revalidation, stale results and recalculation with the latest version.
Both XLSX and XLS were exercised. A separate CSV source supplied an intentional
total discrepancy.

Visual inspection found one application defect: an empty `verifiedTotals: {}`
displayed a green **Verified matched records only** panel with no values. The
results screen now displays **No verified matched totals** with guidance to review
mismatches, missing records and unresolved matches. Positive matched totals retain
their existing display; stale comparisons continue hiding verified totals. The
focused regression failed before the change and passed afterward.

The old browser workflow relied on local-token login and controlled extraction
versions. The new standalone runner works without changing the deployed Google
login mode and obtains invoice values through a real queued provider call. The
reconciliation documentation also incorrectly stated that no editor UI existed;
that historical statement has been corrected.

Diagnostic attempts exposed test assumptions, not extraction defects: this PDF
prints no tax/subtotal, so those values correctly remain null; the documented
difference is right minus left; mismatched-result details are already expanded.
The assertions now follow those actual source/contract semantics. Earlier attempt
artifacts are retained beside the final evidence rather than represented as passes.

## Reproduce

Configure the private `.env` as described in the README, including the live invoice
provider and `MIGRATION_DATABASE_URL` for creating the isolated synthetic test
organization. The runtime APIs still use the restricted application database role.
Start the normal stack; no provider/authentication changes or dependency restarts
are performed by this test.

```powershell
docker compose up -d --wait
npx playwright install chromium
npm run build --workspace @docintel/web
$env:RUN_LIVE_LLM = '1'
try {
  npm run test:reconciliation-browser
} finally {
  Remove-Item Env:RUN_LIVE_LLM -ErrorAction SilentlyContinue
}
```

The explicit opt-in permits live provider charges and document-text egress. The
runner fails before starting when the opt-in or provider configuration is absent.
It does not enable a fake provider, fabricate extraction versions, change `.env`,
or stop the running worker. Test organizations/data remain labelled synthetic for
inspection and normal retention; the loopback server/browser/session are closed.

The runner writes `results.json`, `report.md`, a checkpoint, source hashes and
screenshots below `test-results/reconciliation-browser/<UTC timestamp>/`. Failures
write a screenshot and `failure.json`. These local execution artifacts are ignored
by Git. It also saves the generated mismatch CSV beside its result report.

```powershell
npx vitest run --project node tests/unit/reconciliation.test.ts tests/unit/cross-reconciliation.test.ts --project components tests/components/reconciliation-setup.test.tsx
npx tsc -p tsconfig.tools.json --noEmit
npm run lint
npm run format:check
docker compose build web
docker compose up -d --no-deps --force-recreate --wait web
```

## Observed outcomes

The final post-fix run passed at **17 December 2026, 22:15:25 Asia/Dhaka**
(`2026-12-17T16:15:25.089Z`). Its nine stages took **75.560 seconds** in total.
The local runner used Node `v26.12.0`; the Docker frontend build also passed on
the pinned Node 24 image. The one successful OpenAI call recorded 2,836 input
tokens and 531 output tokens, with an application-estimated cost of USD
`0.0005491`. This estimate covers that final run, not earlier diagnostic attempts.

Final local evidence:

- [Machine-readable result and compared source snapshots](../test-results/reconciliation-browser/2026-12-17T16-14-08-613Z/results.json).
- [Generated stage report](../test-results/reconciliation-browser/2026-12-17T16-14-08-613Z/report.md).
- [Fixed mismatch screen](../test-results/reconciliation-browser/2026-12-17T16-14-08-613Z/07-total-discrepancy.png).

The XLSX comparison ID was `e5f1a570-4e0f-4aae-b38c-cb6fe2e5e038`; its
recalculation was `9c62b382-3022-49ff-8670-f229910d75bf`. The XLS comparison was
`28cc5cd5-3a6d-4e4c-8745-93d43c72429a`; the mismatch comparison was
`511fc26c-5dee-4f6c-9fd4-4de97e3e1ccc`. These records belong to the isolated
synthetic organization, not a normal user's workspace.

| Check                 | Actual outcome                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Upload/progress       | PDF, XLSX, XLS and generated CSV each stored and processed successfully through real Python units                                                                        |
| Live extraction       | One invoice, `INV-0001`, Example Supplier, explicit USD, total 105.00; missing tax/subtotal retained as null                                                             |
| Source setup          | Start disabled until configured; invalid negative header row blocks scheduling; filtered-out selected workbook remains selected                                          |
| XLSX and XLS          | Sheet 2, row 1 headers; reordered columns mapped explicitly; each comparison returns one matched record and one missing-from-left record                                 |
| Verified totals       | USD 105 on each side; right-only USD 99 excluded                                                                                                                         |
| Evidence              | Browser link opens the selected workbook and highlights the matching row/cell; API evidence identifies sheet 2, row 3                                                    |
| Revision/revalidation | Required correction reason enforced; source-backed confirmation appends revision 1 and fresh validation without changing the printed total                               |
| Stale/recalculate     | Original comparison becomes stale and hides totals; new durable job binds the corrected version; both earlier results remain stored                                      |
| Mismatch              | Separate CSV total 106.00 versus PDF 105.00; delta +1, tolerance 0.00, mismatched, no verified totals                                                                    |
| Permissions           | Membership downgrade is reflected by the real session; viewer has no start control; direct recalculation returns 403                                                     |
| Organization scope    | Unauthorized organization overrides for document, original-file and reconciliation routes return 403                                                                     |
| Persistence           | Two immutable extraction versions, one audited correction, fresh findings and two results per matched comparison; recalculated bindings contain the current version only |

## Limits

The focused Vitest run passed **25 tests** (21 Node reconciliation tests and four
React component tests). TypeScript tools checking, ESLint, formatting and both
local/Docker production builds passed. The existing source-setup Playwright
regression also passed against the rebuilt local frontend; that separate test uses
intercepted UI-contract fixtures and is not the evidence for live reconciliation.
The frontend was restarted successfully with the fix; API/worker configuration
and the private `.env` were preserved.

The authentication fixture trusts locally signed Google-format credentials only in
an isolated loopback Express instance. The application session cookie, CSRF,
membership checks and business routes are real. Live Google consent was not run.
Playwright's [shared request/browser cookie jar](https://playwright.dev/docs/api/class-apirequestcontext#cookie-management)
is used to establish the test session without mocking business API responses.

This run covers one small digital PDF and small workbook/CSV fixtures. It does not
establish extraction accuracy on representative invoices, real OCR quality,
multi-page/1,000-page performance, aggregation or currency conversion. Optional
missing fields do not make a matched record a certification of every invoice
field. Elapsed times are workflow diagnostics, not production capacity measurements.
Provider cost fields are estimates from configured prices and observed tokens,
not verified provider billing.
