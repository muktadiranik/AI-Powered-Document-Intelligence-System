# Decimal extraction correction — 17 December 2026

`INVALID_DECIMAL` is a financial contract rejection, not a database decimal error.
A bounded live replay of the failed input returned line discount `0.00%` as a
normalized monetary amount. The original failed response was not retained by the
old implementation, so this replay is evidence of the failure mode, not recovery
of the original model response.

New runs select `invoice-v2` / `invoice-1.0-decimal-v2`. Their provider schema
constrains numeric fields and candidates, while the prompt requires percentage-only
discounts/taxes to retain raw evidence with a null monetary amount and an explicit
unsupported reason. Decimal/evidence validation remains independent of the model.
Legacy policies, prompts, schema hashes and failed history remain intact.

Named dates no longer depend on the host timezone. Empty model fragments or empty
classifications become explicit abstentions rather than empty invoice records.
Actual overlap-only observations still fail. PDF word-atom spacing around observed
hyphens is handled without dropping words or punctuation. A description containing
only an added spaced presentation dash can be reconstructed from exact source
quotes, with an explicit review warning; the original response remains in the
ledger. Unknown quotes, changed words and unsafe numeric normalization still fail.
Rejected provider responses are now retained as history and cannot become successful
checkpoints or accepted extracted values.

## Execution evidence

The latest live worker rerun over the existing normalized document artifact used
OpenAI `gpt-6-luna`, the decimal-v2 contract, 32,000-byte chunks, one concurrent
provider call and disabled application spending limits. It completed on
16 December 2026 at 18:14:21 UTC (17 December in Asia/Dhaka).

| Check                      | Actual result                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Durable extraction job     | `271c9e7f-e779-44b4-9bf2-026883c1547e`, succeeded                                                                               |
| Persisted units            | 1/1 succeeded, zero failed                                                                                                      |
| Persisted observations     | One invoice, one line item                                                                                                      |
| Job creation to completion | 17,405 ms, including dispatch/wait; not an isolated provider latency                                                            |
| Provider calls             | Two succeeded; 32 KB still split this source into two chunks                                                                    |
| Reported usage             | 17,977 input tokens, 2,047 output tokens                                                                                        |
| Application cost estimate  | USD 0.0028212; provider billing not independently verified                                                                      |
| Percentage discount        | Raw `0.00%`, normalized/database monetary amount null, unsupported reason, source evidence retained                             |
| Date and serialization     | Source date preserved; API monetary serialization asserted as strings                                                           |
| Financial validation       | 20 findings persisted; processing success does not imply financial approval                                                     |
| Automated checks           | 261 passed, two opt-in live tests skipped; separate live worker execution above                                                 |
| Spending policy            | Real PostgreSQL checks passed: legacy/capped zero-budget policies reject; explicit unlimited policy reserves and accounts usage |

Private local reports are under `test-results/invalid-decimal/`; `verification.json`
contains persistence assertions, status, usage and policy. Original model observations
are in ignored private reports and the organization-scoped call ledger, not this
document. The original `INVALID_DECIMAL` job remains failed in immutable history.

Intermediate live runs are retained: a 24 KB run saved the invoice but failed on an
empty footer fragment; two fresh runs failed strict text grounding; another saved
the invoice but rejected an empty classification without a reason. These failures
motivated the bounded abstention and source typography cases above. They are not
excluded from a claimed accuracy metric: no representative accuracy claim is made.
The successful rerun establishes this regression path only. It reuses ingestion
artifacts and does not remeasure upload, OCR, Google consent or large-PDF capacity.

## Reproduce checks

```powershell
npm run contracts:export
npx vitest run tests/unit/invoice-extraction.test.ts --maxWorkers=2
npm test -- --maxWorkers=2
npm run typecheck
npm run lint
npm run format:check
npm run test:invoice-policy
```

Start a new extraction in the document screen after deploying the current API and
worker; old jobs retain their policy. The OpenAI setup helper now selects 32 KB and
decimal-v2. Earlier 24 KB performance/quality comparisons remain labelled with
their original configuration in [extraction-optimization.md](extraction-optimization.md).
No additional live calls are needed to inspect the saved successful result.
