# Source citation regression — 17 December 2026

The reported `INVALID_EVIDENCE` failure was reproduced from the retained provider
response and the exact immutable input, without another inference call. A supplier
name citation contained a mistyped source UUID. Its quoted word occurred in both
the supplier header and footer, so guessing a replacement location would be unsafe.
The existing validator correctly rejected the unknown ID.

New runs use `LLM_INVOICE_CONTRACT=evidence-v3` and wire version
`invoice-1.0-evidence-v3`, retaining the decimal-v2 prompt and numeric constraints.
Before each nonempty request, both OpenAI and Groq adapters bind all evidence IDs
and invoice/line anchors to the source IDs supplied in that exact chunk. One shared
definition avoids repeating the enum per field. Values are deduplicated; large
lists use groups of at most 250 values, with bounded counts/string sizes. This
follows the provider's [supported enums and references](https://developers.openai.com/api/docs/guides/structured-outputs).

The exact bound-schema hash and input hash are persisted for every call, including
checkpoint verification, and reservation estimates include the bound schema's full
bytes. Job audit metadata retains the base-template hash. Historical v1/v2 schemas,
hashes and policies are unchanged. The public observation format is still
`invoice-1.0`; no database migration or frontend credential change is needed.

Node source validation is unchanged: every quote must still occur in its cited
atom. There is no fuzzy ID repair or reassignment based on similar text. Empty
chunks retain runtime validation and cannot publish fields with nonexistent evidence.
Constraining identifiers prevents this UUID-copy failure; it does not establish
that every semantically plausible citation is correct. Representative citation and
extraction accuracy remain separate evaluation work.

## Actual execution

One new audited worker run over the affected document's existing ingestion artifact
completed at 13:42:02 UTC on 17 December 2026 (19:42 in Asia/Dhaka).

| Check                      | Result                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| New extraction job         | `f81a1f00-53a9-4314-80e4-4dc9cb1b0a86`, succeeded                                        |
| Processing units           | 1/1 succeeded, zero failed                                                               |
| Persisted result           | One invoice, one line item, 34 evidence rows                                             |
| Source-location assertion  | Supplier word references the actual header atom, not the identical footer word           |
| Call provenance            | Both exact input hashes and input-bound schema hashes independently reproduced           |
| Creation to completion     | 17,857 ms, including dispatch/wait                                                       |
| Provider                   | OpenAI `gpt-6-luna`, two succeeded calls, 32,000-byte chunks, concurrency one            |
| Usage                      | 21,013 input and 2,164 output tokens reported by provider                                |
| Estimated cost             | USD 0.0031833; independent billed cost unverified                                        |
| Spending setting           | Existing explicit unlimited application setting preserved                                |
| Prior failure              | Original `INVALID_EVIDENCE` run/response preserved, not relabelled successful            |
| Regression suite           | 265 passed, two opt-in provider tests skipped; live run above was separate               |
| Real database policy check | Capped/legacy zero-budget rejection and explicit unlimited reservation/accounting passed |

The remaining chunk had no new readable invoice observations and abstained rather
than emitting a second invoice. This was an extraction rerun over existing artifacts;
it does not remeasure uploads, OCR, Google consent, large-PDF capacity or general
accuracy. Earlier performance measurements retain their original schema/configuration;
input-bound schemas add payload/preparation work that has not been benchmarked at scale.

Private local reports are under `test-results/invalid-evidence/`: the diagnosis
contains exact source/model observations, while `verification.json` records persisted
counts, hashes, usage, policy and source-location assertions. These reports remain
ignored by Git. No document text is added to application logs.

Reproduce the automated checks with:

```powershell
npm run contracts:export
npx vitest run tests/unit/invoice-extraction.test.ts tests/unit/groq-provider.test.ts --maxWorkers=2
npm test -- --maxWorkers=2
npm run typecheck
npm run lint
npm run format:check
npm run test:invoice-policy
```

For subsequent documents, deploy the current API/worker and start a new extraction
from the document screen. Old runs retain their saved contract. The already saved
successful invoice is available after refreshing the affected document page.
