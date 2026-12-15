# Deterministic financial validation

The shared Node business layer now evaluates invoices with Decimal.js 10.6.0,
independently of LLM reasoning. No provider is called by these rules. The worker
automatically appends an initial assessment after persisting each extraction
version and its evidence. Results appear as `validationFinding_extractionVersion`
in the existing extraction-results API. Extracted values, line items, review state
and evidence are never repaired, overwritten, deleted or merged by validation.

## Contracts, policy and findings

Runtime schemas and exported JSON Schemas live in
[`packages/contracts/src/financial.ts`](../packages/contracts/src/financial.ts) and
[`financial/v1`](../packages/contracts/financial/v1/input.schema.json). The input
version is `financial-input-1.0`; rules use `financial-rules-1.0`. Each fact has a
nullable value, raw observation and evidence IDs. Amounts/quantities/rates are
canonical decimal strings. Rates are percentage points: `20` means 20 percent.
Locale strings, exponents, NaN, Infinity and excess numeric range are flagged;
the validator never tries another locale or silently repairs parsing.

The explicit default policy is [`financial-policy-1.0`](../packages/business/src/validation/policy.ts).
Its supported precision subset is USD/EUR/GBP/BDT = 2, JPY = 0, KWD/BHD = 3,
and CLF = 4. This subset was checked against SIX's current official XML on
2026-12-13. Other currencies return `insufficient_evidence` until an operator
supplies an appropriate versioned policy; there is no universal two-place fallback.
Unit prices may have finer precision than settlement amounts.

Default rounding is half-even, tax bases remain unrounded until the comparison,
and conversion between net/gross line amounts rounds the combined expression.
Policy supports half-up, half-even, toward-zero (`down`), away-from-zero (`up`),
floor and ceiling; rounded currency tax bases; and separately rounded net/tax
components. These are application policies, not claims about a jurisdiction's tax
law. Document evidence must support the applicable conventions. Cash increments
such as 0.05 are not inferred; a stated rounding adjustment can be checked.

Default absolute tolerance is zero. `tolerances` overrides individual stable rule
codes using nonnegative decimal strings. Expected amounts are rounded at the
explicit stage, then `difference = observed - expected`; the rule passes only if
the absolute difference is within its tolerance. Calculation precision is 100
significant digits, avoiding binary floating-point money operations. Aggregate
line extensions can retain finer precision until the subtotal comparison.

Default required observations are invoice number/date, supplier name, currency
and total. Policy can also require customer, subtotal and tax, or tailor the set
for receipts. Missing/unreadable/ambiguous fields and evidence gaps produce
`insufficient_evidence`, not a financial pass or arithmetic failure. Invalid
populated numbers and invalid ISO calendar dates are separate failed findings.

Every finding contains rule code/version, policy version, severity, outcome,
affected fields, expected/observed values, difference, tolerance, evidence IDs and
a review flag. Numeric values are strings. Outcomes are `passed`, `failed`,
`insufficient_evidence` and `candidate`. A passed component rule is not an overall
invoice approval. Missing conventions and unsupported methods always require
review. The full finding is stored in `details`; decimal columns mirror values
only when they fit `numeric(38,12)`. Larger computed expectations remain exact
strings in `details`, avoiding relational truncation.

## Supported arithmetic and evidence requirements

| Rule                                                               | Evidence needed and behavior                                                                                                                                   |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIN.REQUIRED`, `FIN.DATE`, `FIN.NUMERIC`, `FIN.CURRENCY`          | Required observations, real ISO calendar dates, canonical decimals, explicit supported currency                                                                |
| `FIN.CURRENCY_CONSISTENCY`, `FIN.PRECISION`                        | Explicit component currencies must match; settlement precision violations are reported without rounding the observations                                       |
| `FIN.CONVENTIONS`, `FIN.UNSUPPORTED_CONVENTION`, `FIN.CREDIT_SIGN` | Signed invoice/receipt/credit-note presentation and inclusive/exclusive tax; unsupported methods withheld; signed credit totals must not be positive           |
| `FIN.LINE_EXTENSION`                                               | Quantity and unit price must share an evidenced `per_quantity_unit` basis, net/gross price and amount bases, discount treatment and rounding stage             |
| `FIN.LINE_DISCOUNT`, `FIN.DOCUMENT_DISCOUNT`                       | Single percentage discount on explicitly known extended-price/subtotal base; fixed signed discounts are used as observed components                            |
| `FIN.LINE_TAX`                                                     | Supported single percentage rate and after-discount base; exclusive net tax is base × rate; inclusive gross tax is base − base/(1+rate)                        |
| `FIN.LINE_SUM`                                                     | Complete line list, matching net/gross basis and subtotal explicitly after line discounts but before document adjustments                                      |
| `FIN.DOCUMENT_TAX`                                                 | Aggregate adjusted-subtotal tax with a known single rate, or evidenced per-line rounded tax sum with complete lines and no additional document discount/charge |
| `FIN.TOTAL`                                                        | Complete document adjustments, known subtotal scope/basis and signed components; exclusive adds stated tax, inclusive does not add it twice                    |
| `FIN.ADJUSTMENT_CONTRADICTION`                                     | A nonzero/invalid amount contradicts an evidenced `none` adjustment; no silent repair                                                                          |

Document total checks use the stated subtotal minus document discount plus charges
and rounding adjustment, adding tax only for an evidenced exclusive net basis.
Percent-discount and tax correctness have their own findings; a consistent total
does not prove those components are correct. Shipping is an aggregate charge;
the `adjusted_subtotal` tax basis explicitly includes those charges. Tax-exempt
shipping or mixed taxable bases require separate line groups or another policy.
An absent charge/discount/rounding value is zero only when an evidenced `none`
convention establishes its absence. Missing `adjustmentsComplete` prevents a total
pass. Explicit zero tax/rate remains a real zero, not missing data.

Signed credit quantities, discounts, taxes and charges follow their observed
signs. Negative discounts on signed credits reduce the refund magnitude by
subtraction; no absolute-value/sign conversion is applied. Unsigned credit notes,
compound/withholding/reverse-charge taxes, packed-unit pricing, stacked discounts,
unknown bases and ambiguous completeness return `insufficient_evidence`.

## Shared services and audited review facts

```typescript
const findings = validateFinancialInvoice(input, {
  ...defaultFinancialPolicy,
  version: 'company-financial-policy-v1',
  roundingMode: 'half_up',
  tolerances: { 'FIN.TOTAL': '0.01' },
});

const result = await new FinancialValidationService(db).assess(
  authorizedOrganizationId,
  extractionVersionId,
  requestId,
  idempotencyKey,
);
```

The pure function expects already resolved source evidence. The persistence
service constructs input from immutable extraction observations. The LLM schema
does not provide trusted arithmetic conventions or completeness, so automatic
assessment leaves those facts null. It cannot invent rates or infer that an
unmentioned adjustment is absent.

`assess` also accepts an optional final `{ actorId, reason, input }` parameter for
resolved review facts. This requires a reviewer/admin membership. Evidence IDs
must belong to the same authorized extraction version, and populated review facts
must quote existing evidence. Existing populated observations, line IDs and source
identity cannot be changed. Convention labels are reviewed interpretations of
their quoted evidence; semantic correctness is not inferred merely from a
substring match. New facts are an assessment snapshot, not an extraction correction.
An application must register appropriate evidence from verified source artifacts
before supplying conventions absent from extracted-field evidence. A public
convention-editing UI/endpoint is not part of this change.

Migration `202612130002_financial_validation` adds immutable, tenant-scoped
`FinancialValidationRun` snapshots, input/policy hashes, reviewer attribution and
finding metadata. Each assessment and its findings commit atomically with an
audit event. Repeating a key returns the original assessment; reusing it with
changed policy/facts returns 409. A new key refreshes duplicate candidates against
the current database. Latest reviewed facts are reused for subsequent assessments
and reviewed supplier identity is available to duplicate matching. Findings do not
change invoice `reviewStatus` or `effectiveVersion`.

## Duplicate candidates

Identical-file SHA-256 detection remains the ingestion advisory on `Document`.
Financial duplicate detection does not use hashes. It compares other effective
invoice versions inside the authorized organization and excludes the same invoice,
deleted source documents and older revisions.

An exact candidate requires a resolved supplier identity (namespace-qualified key,
compared exactly), invoice identifier, date, explicit currency and numeric total.
Supplier names alone are weak identity. Fuzzy candidates use token-set name
similarity, a narrowly bounded identifier edit/punctuation comparison, or matching
resolved identifiers with missing/conflicting supporting fields. Missing numbers
produce `DUP.MISSING_NUMBER` and can yield a fuzzy candidate only with supplier,
date, currency and amount support. Conflicting resolved supplier keys prevent
name-based rescue. Identifiers preserve leading zeros; fuzzy candidates never
become automatic exact matches.

Default name-token Jaccard threshold is 0.9 and date window is three days. They are
configurable deterministic heuristics, not calibrated probabilities or measured
accuracy. Exact/fuzzy findings include the candidate invoice/version IDs and
evidence from both sides. All candidates require review; none are deleted or merged.
An unresolved supplier produces `DUP.SUPPLIER_UNRESOLVED`.

The parameterized repository retrieves candidates by case/whitespace-normalized
identifier or bounded date/amount support, in batches of 50 with a maximum of
1,000 effective versions. It reads header evidence rather than page text/line
tables. Hitting the limit or lacking retrieval keys returns an explicit
insufficient-evidence finding. Candidate retrieval is not an exhaustive fuzzy scan
of all historical invoices; absence of a candidate never becomes a no-duplicate
pass. Exact identity matching depends on a trusted supplier resolution supplied by
review/application data; extraction of a supplier name alone does not establish it.

## Verification and references

```powershell
npm run check
docker compose build migrate
docker compose run --rm migrate
docker compose -f compose.yaml -f infra/compose.invoice-tests.yaml up -d --no-deps --wait api worker
npm run test:invoices
npm run test:financial
docker compose up -d --no-deps --wait api worker
```

The invoice test uses the labelled fake provider only to exercise extraction and
automatic assessment persistence. The financial acceptance test requires that
source and makes no provider calls. It checks replay, evidence/role restrictions,
immutable source/findings and controlled relational duplicate fixtures. Reports
are written to `test-results`. Focused tests cover arithmetic policies and missing
evidence. These measurements do not establish tax-law compliance, broad duplicate
accuracy or large-invoice performance.

Official references checked: [Decimal.js API](https://mikemcl.github.io/decimal.js/)
for isolated precision/rounding constructors, and
[SIX ISO currency lists](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html)
including its linked XML for the supported minor-unit subset. No dependency
upgrade or additional arithmetic library was necessary.
