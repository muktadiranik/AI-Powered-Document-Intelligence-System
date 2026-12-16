# Extraction chunk optimization — 16 December 2026

The previous 6 KB configuration repeatedly carried header/tail context into small
requests. The observed PDF required 1,012 planned calls across 25 extraction units.
Calls ran sequentially. The earlier actual run stopped at its $0.10 application
budget after 503.678 seconds: six units succeeded, 19 hit `SPENDING_LIMIT`, and 254
calls were recorded. This was partial processing, not a full-document benchmark.

New jobs use `bounded-v2`, 24,000 input bytes, an 8,192-token output ceiling and
one concurrent call. Repeated context is capped at eight atoms and the smaller of
2,048 bytes or 10% of the request. Fresh source content takes priority; originals,
IDs, evidence coordinates and cell provenance are preserved. No document-wide PDF
rasterization or public-handler inference is introduced. Previous `legacy-v1`
policies remain executable for reproducible checkpoints.

## Offline packing of the same PDF

| Setting                                         |    Before |     After |
| ----------------------------------------------- | --------: | --------: |
| Input limit, bytes                              |     6,000 |    24,000 |
| Planned calls                                   |     1,012 |        89 |
| Repeated context-atom occurrences               |    14,001 |       525 |
| Serialized input bytes, excluding prompt/schema | 5,927,784 | 1,887,789 |

This comparison made zero provider calls. It measures packing, not latency or
accuracy. All 254 historical call input hashes were reproduced exactly by the
legacy implementation. Evidence:
`test-results/extraction-optimization/document/packing.json`.

## Actual rerun of that PDF

The optimized application performed a new versioned extraction from the existing
normalized source, preserving the earlier partial run and its history.

| Runtime measurement     |  Earlier capped run | Optimized unlimited run |
| ----------------------- | ------------------: | ----------------------: |
| Elapsed seconds         |             503.678 |                 164.371 |
| Completed units         |              6 / 25 |                 25 / 25 |
| Actual provider calls   |                 254 |                      89 |
| Terminal state          | partially_succeeded |               succeeded |
| Spending-limit failures |                  19 |                       0 |
| Estimated charge, USD   |          0.09661010 |               0.0895075 |

The baseline stopped early, so these are different completion denominators; this
is not a controlled full-document speedup ratio. The optimized run reported
871,915 input and 4,632 output tokens. No provider errors occurred. Billed costs
are not verified. Both stages exclude prior upload, OCR and text normalization.

**Content result:** all 89 optimized responses were classified `unsupported` for
the current invoice/receipt task, and zero invoices were emitted. Processing
success does not establish financial extraction success or classification accuracy.
No adjudicated gold labels were supplied for this PDF. Broader financial-statement
interpretation is outside the current invoice output schema; no invoice values
were invented to force a result.

Evidence: `test-results/extraction-optimization/document/before-runtime.json`
and `after-runtime.json`, with model, policy, call timings, token usage and states.

## Live synthetic quality and latency comparison

Hand-authored development fixtures cover two invoices in one file, continuation
pages, four line items, missing headers, ambiguous currency, conflicting totals,
and embedded instructions. There are two documents, three source pages, three
expected invoice/receipt boundaries and 24 labelled header values/states. Gold
labels are not sent to the model. These are not representative or held-out data.

Both profiles used `gpt-6-luna`, reasoning `none`, one concurrent request, no
retries and an 8,192-token output ceiling. One sequential before/after pair ran.

| Measurement                         | Before |   After |
| ----------------------------------- | -----: | ------: |
| Calls                               |      9 |       3 |
| Elapsed seconds                     |  45.86 |   39.42 |
| Reported input tokens               | 21,885 |   6,962 |
| Reported output tokens              |  4,615 |   3,060 |
| Correct header values/states        | 8 / 24 | 24 / 24 |
| Matched expected invoice boundaries |  1 / 3 |   3 / 3 |
| Matched expected line items         |  3 / 4 |   4 / 4 |

The optimized profile correctly represented all eight missing/uncertain header
states and both conflicting total candidates; no unsupported populated header
values occurred in its validated outputs. Baseline responses included
`INVALID_CLASSIFICATION`, `CONTEXT_ONLY_INVOICE` and `INVALID_NULL_FIELD` failures.
Valid partial predictions are retained in scoring; missing predictions count
incorrect, and no failed documents are removed from denominators. Unsupported
value counts concern validated predictions; rejected responses are reported
separately. Line matching requires all labelled attributes to agree, with each
predicted row used at most once. Decimal strings are compared numerically; other
strings use NFKC, collapsed whitespace and case folding.

The receipt input was unchanged between profiles and its responses differed;
that quality difference cannot be attributed to chunking. Model variability,
sequential order, small sample size and non-isolated host load prevent a general
accuracy or speedup claim. Representative quality, repeated statistical trials,
1,000-page model capacity and provider billing remain unverified.

Raw execution evidence:
`test-results/extraction-optimization/2026-12-16T16-44-00-128Z/`.
The same saved validated predictions were rescored with partial-success retention
without new calls:
`test-results/extraction-optimization/2026-12-16T16-47-18-728Z/`.
Reports include dataset hash/provenance, model/prompt/schema versions, hardware,
Node version, configuration, token usage, timings and failure codes.

## Commands and spending policy

```powershell
# Offline packing only; no provider calls.
npm run bench:extraction

# Small labelled live comparison; uses the configured paid provider.
$env:RUN_LIVE_LLM = '1'
npm run bench:extraction -- --live
Remove-Item Env:RUN_LIVE_LLM

# Recompute metrics from recorded predictions without new provider calls.
npm run bench:extraction -- --rescore test-results/extraction-optimization/<run>

# Real database checks of capped, legacy and unlimited reservations; no inference.
npm run test:invoice-policy

# Full default unit/component suite; live provider tests are opt-in.
npm test -- --maxWorkers=2
```

The explicit `LLM_SPENDING_LIMITS_ENABLED=false` mode removes application run/day
caps. Zero budget values alone do not mean unlimited. Accounting remains enabled;
provider billing, credits and rate limits remain external. Older policies retain
their original caps. A real PostgreSQL check verified that capped/legacy zero
budgets reject reservations while explicit unlimited mode records a positive
reservation. Evidence: `test-results/invoice-policy/results.json`.

The revised application displays invoice unit progress as units complete.
Within-unit provider-call progress is not yet displayed. Resource limits,
timeouts and bounded retries remain in place.

Verification: `npm test -- --maxWorkers=2` passed 241 tests with two optional live
tests skipped. The live before/after comparison above ran separately. Runtime
PostgreSQL policy checks passed without inference. TypeScript, lint, formatting,
image builds and restarted service readiness were checked for this change.
