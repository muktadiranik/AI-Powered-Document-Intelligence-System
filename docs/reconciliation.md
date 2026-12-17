# Cross-document reconciliation

The dedicated reconciliation module compares explicitly selected PDF extraction
versions against other PDF versions or mapped XLSX/XLS/CSV processing artifacts.
It also compares batches to identify missing, duplicate, conflicting and ambiguous
records. The Node worker performs deterministic comparisons; no LLM, semantic
embedding service or spreadsheet formula engine is involved.

## Public API and durable execution

All endpoints require the existing bearer authentication and organization scope.
Reviewers/admins can create profiles/jobs, recalculate and correct invoices;
viewers can read their organization's history.

| Endpoint                                                            | Behavior                                                                                     |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `POST /api/v1/comparison-profiles`                                  | Validate and register an immutable profile name/version                                      |
| `GET /api/v1/comparison-profiles`                                   | Latest 100 profile registrations                                                             |
| `POST /api/v1/reconciliations`                                      | Persist explicit source groups, profile snapshot, dependencies and outbox; returns 202       |
| `GET /api/v1/reconciliations/{id}`                                  | Status, profile/source snapshots, counts, verified totals and stale invalidations            |
| `GET /api/v1/reconciliations/{id}/results?after={last result UUID}` | Up to 50 immutable result records and a job-level stale flag                                 |
| `POST /api/v1/reconciliations/{id}/recalculate`                     | `{"useLatestSources":true}` creates a new job with current invoice versions/spreadsheet runs |
| `POST /api/v1/invoices/{invoiceId}/corrections`                     | Append a reviewed extraction version and audit record; invalidate dependent comparisons      |

Job creation and recalculation require a UUID `Idempotency-Key`. Repeating the
same input/key returns the same job; changed source/profile input returns 409.
Changed profile definitions require a new version. Profiles, source bindings,
results, corrections and extraction versions retain immutable history. Existing
legacy two-document models remain readable; new jobs use explicit groups.

Jobs contain a linked `ProcessingJob` for durable outbox dispatch, bounded attempts
and lease fencing. A dedicated BullMQ queue and worker execute reconciliation.
Duplicate delivery cannot append duplicate results. Expired database leases recover
with a new dispatch generation, at most three attempts. Transient source failures
receive bounded backoff; permanent mapping/contract/limit errors terminate with
structured failure codes. Node alone writes the database. Python continues to
produce raw bounded artifacts and never consumes this queue.

## Profiles and explicit sources

The ready-to-use TypeScript template is
[`defaultComparisonProfile`](../packages/business/src/reconciliation/profile.ts).
Runtime schemas and exported JSON Schemas are in
[`contracts/src/reconciliation.ts`](../packages/contracts/src/reconciliation.ts)
and [`reconciliation/v1`](../packages/contracts/reconciliation/v1/profile.schema.json).

A profile records name/version, `normalization-1.0` choices, business-key fields,
required/optional field rules and decimal tolerances, date tolerance in days,
fuzzy proposal thresholds, optional aggregation, line rules, exchange rates,
rounding and record limits. The default compares identifiers, supplier/customer,
date, currency, subtotal/tax/total, and product-code line items. It requires all
those observations; unavailable data abstains. Applications can explicitly make
fields optional or disable line comparison. Missing optional fields remain
`insufficient_evidence` at field level but do not block an otherwise verified
match under that profile. Populated optional fields that conflict still mismatch.
This is conditional equality under the selected profile, not proof of every
possible financial property.

The source shape is explicit and pinned:

```json
{
  "profileId": "{registered profile UUID}",
  "left": [
    {
      "kind": "invoice_versions",
      "documentId": "{PDF document UUID}",
      "versionIds": ["{extraction/correction version UUID}"]
    }
  ],
  "right": [
    {
      "kind": "invoice_versions",
      "documentId": "{other PDF UUID}",
      "versionIds": ["{other extraction version UUID}"]
    }
  ],
  "recalculatesJobId": null
}
```

Each side accepts up to ten source groups. A PDF group selects up to 100 invoice
versions. Both PDF extraction snapshots and spreadsheet runs require fully
successful raw document processing; incomplete sources are rejected rather than
used to declare missing records. Explicit historical selections can be evaluated,
but are marked stale when superseded. Source groups may not overlap the same
version or spreadsheet sheet/run. Record membership is checked again by the
comparison engine, preventing the same physical record from being counted twice.

A spreadsheet source replaces a right-side group with:

```typescript
const mapping = {
  sheetOrdinal: 2, // one-based workbook sheet; CSV uses 1
  headerRow: 1, // zero means headerless; then numeric columns are required
  columns: {
    invoiceNumber: { header: 'invoice_number' },
    supplier: { header: 'supplier' },
    supplierIdentity: null,
    customer: { header: 'customer' },
    date: { header: 'date' },
    currency: { header: 'currency' },
    subtotal: { header: 'subtotal' },
    tax: { header: 'tax' },
    total: { header: 'total' },
    code: null,
    description: null,
    unit: null,
    quantity: null,
    unitPrice: null,
    amount: null,
  },
  numberLocale: 'canonical', // or en-US, de-DE, fr-FR
  dateOrder: 'iso', // or dmy, mdy
  rowsAre: 'invoice_records', // or line_records, with explicit aggregation
};
const source = { kind: 'spreadsheet', documentId, processingJobId, mapping };
```

Column selectors can instead be `{column: 3}` (one-based). Duplicate or absent
selected header names fail explicitly. Empty/repeated structural header rows are
skipped. Merged cells are not silently forward-filled. Row/cell/sheet/address
evidence is retained. User-selected locale/date rules govern string cells; native
numeric/date cells keep safely derived typed normalization. Formula/cache values,
cell errors and unreadable numbers remain unavailable. No macros, external links
or formulas are executed. Missing mapped columns do not become invented values.

## Matching, ambiguity and line comparisons

Identifiers retain their original raw and prior normalized values. Profile
normalization explicitly specifies NFKC, trimming, whitespace, case handling and
whether spaces/hyphens in identifiers are removed. Leading zeros are preserved.
Actual normalized matching keys and profile rules are saved with results.

The engine first groups by a unique exact normalized business key (default invoice
number plus supplier). Other profile choices can add customer or resolved supplier
identity. Supplier/customer/date/amount/currency comparisons provide independent
support and differences; equal totals alone never prove a match. Duplicate keys
on either side produce `duplicate_candidate`, with all involved records retained.
No row-order allocation or amount-based tie-break forces an ambiguous key.

Fuzzy matching uses deterministic token-set party similarity and supporting
identifier/date/currency/amount observations only to propose candidates. Connected
candidate groups remain `ambiguous`, even if there is just one fuzzy proposal.
No semantic similarity is treated as financial equality. Unknown keys without a
supported candidate produce `insufficient_evidence`; known unmatched keys produce
`missing_from_left` or `missing_from_right`. For example, `missing_from_left`
means records were present only in the right group.

Lines match by exact normalized product/service code. Optional fallback is exact
normalized description, explicitly selected in the profile. Position and fuzzy
descriptions are never fallback proof. Missing keys abstain; repeated line keys
remain ambiguous unless `lineItems.aggregation = sum_same_key` is explicit.
That mode sums quantity/amount/tax while preserving required invariant price/unit
fields; conflicting invariant observations abstain. Line comparisons retain
differences, tolerances and evidence, and can make the whole pair mismatched or
ambiguous despite matching invoice totals.

One-to-many record matching is enabled only by a profile `aggregation` declaration:
side, grouping fields, summed fields, concatenated lines and duplicate-row policy.
Grouping must include the complete business key and currency. Unsummed fields are
invariants; unknown/conflicting operands remain unknown. Identical member rows are
quarantined unless `allowDuplicateRows:true` explicitly permits counting distinct
equal-content rows. Every source record still has a unique membership ID. Without
aggregation, several rows for one business key remain duplicate candidates.

## Money, exchange rates and verified totals

Money comparisons use Decimal.js with 100 significant digits. Absolute tolerances
are canonical nonnegative decimal strings. Difference is compared-right minus
left. Dates have a separate integer-day tolerance. No financial values are changed.

Currency conversion is disabled unless the profile specifies exactly one positive
rate from right currency to left currency, a source label and a real effective
date. Both document dates must equal that date. Conversion multiplies right-side
monetary values, using explicit target precision and half-even/half-up rounding;
quantities are not converted. Original currencies and amounts remain in the
differences, alongside the compared value and rate provenance. No rate URL is
fetched, and no live rate or unspecified inverse conversion is inferred. Supported
currency precision is explicitly configured in the profile.

Results use exactly these statuses: `matched`, `mismatched`, `missing_from_left`,
`missing_from_right`, `ambiguous`, `duplicate_candidate`, `insufficient_evidence`.
Each has record membership IDs, match reasons, normalization keys, field/line
differences, tolerances and evidence from both sources where available.

Verified totals include only `matched` results, grouped by comparison currency,
with each member counted once. Missing, conflicting, duplicate, ambiguous and
insufficient records do not contribute. A stale job exposes `verifiedTotals:null`
through the API, while immutable historical calculations remain stored for audit.

## Corrections and stale history

Corrections require the current `fromVersionId`, a reason, changed header/line
fields and existing evidence IDs from that authorized version. A field patch is
`{raw, value, evidenceIds, unavailableReason}`. Null values need a reason. Money
must be decimal strings and dates must be real ISO dates. A stale `fromVersionId`
returns 409. Lines are addressed by their existing line-item UUIDs.

The service appends a new extraction version, line versions, manual evidence,
correction record and audit event. Manual values are labelled as human assertions;
they are not claimed to be substrings validated by the machine extractor. The
original PDF/artifact, machine observations and prior evidence remain immutable.
Unchanged fields/lines are copied, and financial validation creates separate
findings for the new version without asking an LLM.

Updating an invoice's effective version atomically triggers dependency
invalidations in PostgreSQL. Source-document reprocessing/deletion also invalidates
affected jobs. This covers queued/running jobs as well as completed ones. A result
computed from old snapshots can remain as history but cannot expose fresh verified
totals after the correction. Recalculation selects the current effective versions
and creates a new job linked by `recalculatesJobId`; it never rewrites old results.

## Bounds, tests and remaining scope

`RECONCILIATION_CONCURRENCY` defaults to one per worker replica (maximum two).
`RECONCILIATION_TIMEOUT_MS` defaults to 120 seconds. Profile record limits default
to 1,000 per side, with a 2,000 maximum. Artifacts are verified individually;
records are bounded to 16 MB per side, and persisted reports to 16 MB. Fuzzy scans
stop at 250,000 pair checks and the configured proposal limit. Limit failures are
explicit and do not silently drop records. New-job JSON requests allow 128 KB;
other API JSON requests keep the existing 32 KB limit.

```powershell
npm run check
docker compose build migrate
docker compose run --rm migrate
docker compose up -d --no-deps --wait api worker
npm run test:reconciliation
```

The acceptance script uploads real PDF/XLSX/XLS/CSV fixtures, uses controlled
extraction fields grounded in actual PDF text/boxes, and exercises the real API,
outbox, worker, storage and database. It temporarily stops/restores the worker for
lease tests and writes `test-results/reconciliation-acceptance.json`. It makes no
provider call. Controlled human overrides test version/stale behavior, not invoice
field accuracy. See [actual verification](reconciliation-verification.md).

That historical script requires local authentication in a dedicated test stack.
For the current Google-session application, the separately runnable
`npm run test:reconciliation-browser` exercises actual browser uploads, live
invoice extraction, sheet-2 mapping, results/evidence, audited revisions and stale
recalculation using real workers and persistence. It requires an explicit
`RUN_LIVE_LLM=1`, a built frontend, running Compose infrastructure and configured
provider credentials. It uses controlled Google signing keys only in an isolated
loopback API, without changing the deployed login mode. See the
[commands and measured evidence](reconciliation-browser-verification.md).

The React reconciliation/profile setup and results interface is implemented; see
the [user guide](user-guide.md#compare-a-pdf-invoice-with-excel).
Arbitrary tax/accounting inference, currency-rate
discovery, unrestricted fuzzy search, subset-sum allocation, forward-filling
spreadsheet invoices and measured large-batch accuracy/performance remain outside
the implemented profile rules. Existing incomplete processing results remain
preserved but cannot be used to certify missing records here.

No dependencies were upgraded. Official references checked include
[BullMQ idempotent jobs](https://docs.bullmq.io/patterns/idempotent-jobs),
[stalled jobs](https://docs.bullmq.io/guide/jobs/stalled) and
[PostgreSQL concurrency/locking](https://www.postgresql.org/docs/17/explicit-locking.html).
