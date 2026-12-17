# Invoice extraction

> Follow-up: [deterministic financial validation](financial-validation.md) now appends
> separate findings after extraction. Arithmetic conventions remain evidence-backed
> review facts; extracted values and their empty calculated-field objects stay intact.

Invoice extraction is an explicit, organization-scoped run over the immutable IR
artifacts of a completed document-processing job. Python still produces raw
observations only. Node workers call the LLM; shared Node application services own
all relational writes. Existing sources, ingestion results and review state remain
independent. No remote inference is enabled by default.

## Start and inspect

Run the existing local setup/start commands in the root README. Migration
`202612130001_invoice_extraction` adds the LLM call ledger, tenant guards and line
code/unit/amount columns. No database reset is required. Upload and process the
file first, then use the reviewer/admin bearer token:

```http
POST /api/v1/documents/{documentId}/invoice-extractions
Authorization: Bearer {token}
Idempotency-Key: {new UUID}
Content-Type: application/json

{"sourceJobId":"{completed ingestion job UUID}"}
```

The response is the persisted extraction job (202). Reusing the key returns that
same job; changing the source with the same key returns 409.

| Endpoint                                                                     | Result                                                                                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/invoice-extractions/{jobId}`                                    | Status, persisted unit counts, failed-unit reasons, call count and estimated charges as decimal strings   |
| `GET /api/v1/invoice-extractions/{jobId}/invoices?after={last version UUID}` | Up to 20 extraction versions, line items and field evidence; use the last returned version ID to continue |
| `POST /api/v1/invoice-extractions/{jobId}/cancel`                            | Reviewer/admin cancellation, audited, fenced against subsequent result publication                        |

Viewers can read their organization's results. No request body selects the
provider, endpoint, price, organization or model. These are operator settings.
Start a new extraction run with a new key after changing policy or correcting a
terminal failure. Prior extraction versions and provider responses remain intact;
new runs currently create new invoice records rather than silently superseding a
reviewed invoice. Business-invoice duplicate detection is separate work.

## Versioned observations and evidence

New runs default to `LLM_INVOICE_CONTRACT=evidence-v3`. The
[v3 schema template](../packages/contracts/invoice/v3/output.schema.json) retains the
decimal-v2 constraints and adds a shared source-ID definition. For each nonempty
chunk, both providers bind evidence IDs and invoice/line anchors to an enum of
only that chunk's source IDs, including permitted overlap. The enum is declared
once and referenced throughout the schema. Quotes must still match their cited
atoms under Node validation; IDs are never fuzzily repaired or reassigned to a
different matching word. Empty chunks retain runtime source validation.

Each call ledger `schemaHash` covers the exact input-bound schema sent to the
provider; reservation estimates include its full bytes. Job-level audit metadata
identifies the base template. Saved `legacy-v1` and `decimal-v2` policies continue
using their original contracts and hashes. See the
[live regression evidence](invalid-evidence-fix.md) for the reported failure.

The [v2 provider schema](../packages/contracts/invoice/v2/output.schema.json) constrains
normalized money/quantities and conflicting candidates to canonical decimal strings
or null. The [v2 prompt](../packages/business/prompts/invoice/v2/system.txt) explicitly
separates percentage rates from monetary amounts. For example, an observed `0.00%`
discount retains its raw text/evidence, with a null monetary value, `unsupported`
reason and `RATE_WITHOUT_AMOUNT` warning. It is never converted to zero money.
The public observation format remains `invoice-1.0`; saved policies select the wire
schema/prompt versions. Historical schemas and prompts are preserved for old jobs.

Named English dates are parsed as calendar dates without host timezone conversion;
invalid calendar dates and ambiguous numeric dates remain rejected. Evidence matching
allows whitespace around an observed hyphen. For descriptions only, an added spaced
presentation dash between otherwise identical source words can be reconstructed from
the exact quoted words, with `DESCRIPTION_RECONSTRUCTED_FROM_SOURCE_WORDS` exposed for
review. Changed words, unknown source IDs and unsafe numeric normalization still fail.
Entirely empty fragments become explicit `EMPTY_INVOICE_FRAGMENTS_ABSTAINED` chunk
classifications; fragments containing observations supported only by overlap still fail.
The call ledger retains original provider responses, including rejected observations;
only successful, revalidated calls can be reused as checkpoints. Raw responses are
not written to application logs or published as accepted financial values.

The shared [runtime schema](../packages/contracts/src/invoice.ts), exported
[JSON Schema](../packages/contracts/invoice/v1/output.schema.json), and
[system prompt](../packages/business/prompts/invoice/v1/system.txt) are versioned.
The provider returns invoice/receipt fragments and explicit unsupported/unreadable
classifications. Header fields are invoice number/date, supplier/customer name,
subtotal, tax, total and currency. Lines carry description, code, quantity, unit,
unit price, discount, tax and line amount.

Each field contains `raw`, `normalized`, `unavailableReason`, `evidence` and
`candidates`. Money and quantities are decimal strings; relational values use
`numeric(38,12)` and API serialization preserves strings. Missing observations use
null with missing/ambiguous/unreadable/unsupported reasons. Raw-but-ambiguous
observations can retain their quoted raw value and a null normalized value.
Conflicting candidates leave the selected value null and remain inspectable.
Model confidence is neither requested nor accepted in the strict output schema.

Evidence identifies server-generated source atoms. PDF/image atoms retain page or
frame, normalized source boxes and polygons; spreadsheet row atoms retain sheet,
row, individual cell addresses/raw values and prior normalization metadata. Node
checks quoted substrings and field raw values against those immutable atoms.
Unknown IDs, unsupported numeric/date transformations, ungrounded values and
currency codes inferred solely from symbols fail explicitly. An explicit supported
currency code is required. Formula-derived cached values are withheld as
unverified rather than treated as confirmed observations. The raw IR is preserved.

Node stores field evidence linked to the source artifact/checksum, immutable
extraction versions and line items, and audited run events. `fields.extracted`
contains observations; `fields.calculated` remains an empty object. No missing
subtotal, tax, total, discount or line amount is calculated during extraction.
Generic line amounts are stored in `lineAmount`, without assuming net or gross.

## Bounded processing and grouping

One durable extraction unit is created per successful source IR artifact. The
worker verifies the immutable object version, checksum and document/unit IDs.
It holds the current artifact and a small sample of the immediately preceding
artifact, splitting into inputs bounded by `LLM_MAX_INPUT_BYTES` (default 24,000
UTF-8 bytes including overlap and locators). The system prompt and schema are
additional fixed overhead, included in the token/cost reservation. A single atom
that exceeds the budget fails explicitly; source text is never silently cut.

Overlap includes bounded first/tail source atoms, marked `contextOnly`. Spreadsheet
blank/repeated-header rows and duplicate PDF ruled-table views are excluded.
Other repeated headers, footers, carry-forward subtotals and continued tables are
addressed by the versioned extraction prompt. Context-only invoices/lines are
rejected. Source atom IDs persist across overlapping chunks, allowing line-item
deduplication by source identity rather than matching descriptions or amounts.
Equal line values in distinct source rows remain distinct.

Fragments merge only within adjacent source units/chunks, without conflicting
invoice number/supplier/date/customer/currency, and with shared explicit identity
evidence or an explicit continuation plus matching invoice number and supplier.
Missing source pages and sheet boundaries break adjacency. Unproven continuations
remain separate with a warning. Receipts without identifiers are supported, but
ambiguous cross-page ownership is deliberately left for review.

Successful calls are checkpointed independently before final unit publication.
Duplicate delivery reuses matching input/prompt/schema checkpoints. A failed later
chunk preserves earlier chunk results. Leases, bounded dispatch generations and
at most three worker recoveries fence stale results. Cancellation aborts further
calls and prevents publishing late results; an already accepted provider request
may still incur a charge. Database-to-BullMQ dispatch uses the existing outbox and
a dedicated invoice queue. Global expiring Redis permits bound LLM concurrency.

Engineering admission limits are 2,000 source units, 256 chunks per unit, 30 invoice
fragments/200 lines per provider response, 8 MB persisted results per unit, and
16 MB of accumulated extraction summaries/1,000 fragments per finalization. These
are safety limits, not measured capacities. Finalization reads unit results one at
a time and retains referenced evidence only. Limit failures keep checkpointed
responses and expose structured reasons. Full 1,000-page invoice-extraction
performance and large-invoice continuation quality have not been measured.

## Provider configuration and spending

`LLM_PROVIDER=disabled` is the default. `fake` is explicitly test-only and rejected
in production. It parses only exactly labelled deterministic fixture rows and
marks output with `FAKE_PROVIDER_TEST_OUTPUT`; it provides no AI accuracy evidence.

For metered inference, set `LLM_PROVIDER=openai` or `groq`, `LLM_API_KEY`, and `LLM_MODEL` to an
operator-selected model supporting structured output. Configure current positive
`LLM_INPUT_USD_PER_MILLION`, `LLM_OUTPUT_USD_PER_MILLION`, `LLM_RUN_BUDGET_USD`
and `LLM_DAILY_BUDGET_USD`. No model, price or benchmark is guessed. Recreate API
and worker after editing `.env`:

```powershell
docker compose up -d --no-deps --force-recreate --wait api worker
```

Concurrency (1–4), per-call timeout (1–120 seconds), maximum output tokens
(256–16,000), maximum input bytes and attempts (1–3) are configurable. Each run
snapshots policy. The adapter uses the fixed HTTPS OpenAI Responses endpoint,
strict `text.format` JSON Schema, `store:false`, no tools, and no conversation
history. Groq uses its fixed HTTPS Chat Completions endpoint with strict
`response_format.json_schema`, no tools and no streaming. There is no
document-selected URL, endpoint override or cross-provider fallback. Prompt, schema,
provider adapter, configured model and actual returned model/response ID are
recorded alongside input/prompt/schema hashes and available usage.

### OpenAI

Save an OpenAI API key as `LLM_API_KEY` in private `.env` and configure a funded
API project. The Groq key is not valid with OpenAI. The setup helper makes no
model calls and refuses a key with Groq's `gsk_` prefix:

```powershell
npm run llm:openai-setup -- --run-budget-usd 0.10 --daily-budget-usd 1.00
docker compose build migrate
docker compose up -d --no-deps --force-recreate --wait api worker
```

Provide both limits, or explicitly choose `--unlimited`. This selects `LLM_PROVIDER=openai`,
`LLM_MODEL=gpt-6-luna`, `LLM_GROQ_FREE_PLAN=false`, one concurrent call, a
60-second timeout, 32,000 input bytes, 8,192 output tokens and two attempts.
The earlier controlled chunking comparison used 24,000 bytes; its measurements
remain historical evidence for that configuration.
`LLM_REASONING_EFFORT=none` is sent only when explicitly configured, so older
models are not given unsupported reasoning parameters. The setting is snapshotted
in the job policy. Existing immutable policies remain readable.

Standard input/output estimates are $0.10/$0.50 per million tokens, verified on
16 December 2026 in the [official model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna).
Review estimates when provider prices change. The helper does not print or
replace the key, configure provider billing, change Google authentication or
enable embeddings. Application limits remain estimates, not contractual billing caps.
No tools, document-selected endpoint or provider fallback are enabled.

Start a new invoice extraction against the existing normalized document after
switching providers; old Groq jobs keep their original policy and history.
For an optional bounded synthetic check, set `RUN_LIVE_LLM=1` and run
`npx vitest run --project live tests/live/provider.live.test.ts`. It validates
real structured output, source evidence, missing values and reported token usage;
results go to `test-results/live/provider.json`. A passing synthetic check does
not establish representative financial extraction accuracy.

`LLM_CHUNKING_VERSION=bounded-v2` limits repeated context to at most eight atoms
and the smaller of 2,048 bytes or 10% of the request, preserving source text,
atom IDs and provenance. Each source atom is emitted exactly once as new input.
Old job policies without a chunking version use `legacy-v1`, preserving input
hashes/checkpoints. No historical results are rewritten.

`LLM_SPENDING_LIMITS_ENABLED=false` explicitly disables per-run and organization
daily application caps while retaining positive price estimates, durable call
records, token usage and estimated charges. `npm run llm:openai-setup -- --unlimited`
sets that flag and clears the unused budget values. The default is capped mode;
missing flags in historical job snapshots retain capped behavior. Provider billing
and quota controls remain external. Timeouts, bounded retries, parser/input/output
limits and concurrency limits remain active. See [measurements](extraction-optimization.md).

To verify a queued synthetic PDF through real storage, Python, BullMQ, the active
invoice provider and database persistence, set `RUN_LIVE_LLM=1` and run
`npm run test:invoice-provider`. It uses an isolated synthetic organization and
controlled Google signature fixtures on a loopback-only API; this does not verify
live Google consent. It makes a real provider request under the configured run
and organization budget and writes `test-results/openai/<timestamp>/results.json`.
The older `npm run test:groq` entry remains a Groq Free Plan-only wrapper.

Executed on 16 December 2026: the live OpenAI adapter and queued synthetic PDF
checks passed with `gpt-6-luna`, `reasoning.effort=none`, a $0.10 run limit and
$1.00 organization UTC-day limit. The latter persisted one invoice in one
provider call and retained source evidence/idempotency:
`test-results/openai/2026-12-16T16-22-15-071Z/results.json`.
The standalone adapter report is `test-results/live/provider.json`. Actual
provider billing remains unverified; representative extraction quality is unmeasured.
The complete default suite passed (238 tests, two opt-in live tests skipped);
type checks, ESLint, formatting, image build and API/worker readiness passed.

The Node image now retains Prisma's verified engine download cache between
builds. Initial download failures still require working DNS/network access;
checksums and version pins are not bypassed.

### Groq Free Plan

Save a Groq key as `LLM_API_KEY` in private `.env`. Confirm that the Groq organization
is on the **Free Plan**, with paid billing disabled, before running:

```powershell
npm run llm:groq-setup -- --free-plan
docker compose build migrate
docker compose up -d --no-deps --force-recreate --wait api worker
```

The helper preserves credentials and Google authentication. It selects
`LLM_PROVIDER=groq`, `LLM_MODEL=openai/gpt-oss-20b`, `LLM_GROQ_FREE_PLAN=true`,
one concurrent call, 6,000 input bytes, 4,096 output tokens, a 60-second timeout,
two attempts and zero prices/budgets. The zero estimate is an operator assertion
of Free Plan usage, not a verified provider invoice. Groq enforces its free quotas;
the application cannot inspect or control the account's billing plan. Keep paid
billing disabled. To switch to metered usage, explicitly unset the free-plan flag
and configure positive prices and run/daily budgets. Old metered accounting does
not prevent free-plan calls; no metered spending reservation is made for them.

As verified in official documentation on 16 December 2026,
[`openai/gpt-oss-20b` supports strict schema output](https://console.groq.com/docs/structured-outputs).
Free quotas and billing are account-level controls; see
[rate limits](https://console.groq.com/docs/rate-limits) and
[billing](https://console.groq.com/docs/billing-faqs).
Quota exhaustion is reported explicitly after bounded retries; there is no paid
fallback. Large documents may exceed free daily quotas. A model's schema support
does not establish financial extraction accuracy. Semantic search remains a
separate embedding-provider configuration.

Only Node workers send bounded intermediate text/provenance to
`https://api.groq.com/openai/v1/chat/completions`. No original file, arbitrary URL,
API key or model request is sent through browser code. Provider data handling
remains subject to the Groq account's retention/privacy settings.

For one optional synthetic live adapter check (not an accuracy benchmark):

```powershell
$env:RUN_LIVE_LLM = '1'
npx vitest run --project live tests/live/groq.live.test.ts
Remove-Item Env:RUN_LIVE_LLM
```

The test writes `test-results/live/groq.json` with actual model, token usage and
latency; billed cost remains unknown. Default tests make no live inference calls.

For a real queued synthetic PDF run through MinIO, Python, BullMQ, live Groq and
invoice/evidence persistence, leave the stack running and use
`$env:RUN_LIVE_LLM='1'; npm run test:groq`. It creates an isolated synthetic
organization and retains its results. Its loopback API uses controlled Google
signature keys; the real public Google verifier is not modified.

Executed on 16 December 2026: the live adapter check and queued pipeline both
passed. The latter persisted one invoice with six evidence records and one Groq
call, with an idempotent start. Evidence:
`test-results/groq/2026-12-16T15-31-35-133Z/results.json`. Default tests passed
with `npm test -- --maxWorkers=2`: 234 passed, two optional live tests skipped.
The earlier unbounded test run timed out starting three workers during a concurrent
Docker build; limiting test concurrency resolved it. These synthetic checks are
not representative extraction accuracy or capacity measurements.

Before every attempt, an organization-wide PostgreSQL advisory lock serializes a
durable worst-case estimate reservation. The estimate uses input UTF-8 byte bounds
plus prompt/schema/framing overhead, maximum output tokens and operator prices.
Run and organization UTC-day limits include concurrent and unknown-outcome calls.
Usage-based estimates replace the reservation when available. Refusal, truncation,
invalid schema/evidence and permanent HTTP errors stop explicitly. Rate limits,
network errors, timeouts and HTTP 5xx receive bounded exponential backoff.
Unknown billed outcomes keep their full reservation, including after a crash.

These are application estimate limits, not a contractual cap on provider billing:
prices can change, accounting boundaries/tokenization differ, and unknown requests
may be billed. Configure provider-side project limits as well. No cost figure in
the test ledger is an actual remote charge. No live credentials were configured
in the implementation environment.

## Untrusted document boundary

Document text, cells and embedded instructions are serialized as user data under a
fixed system task. They cannot add tools, change the fixed provider origin, trigger
application tool execution or network fetches. Source-grounding checks run after
schema validation. These controls do not establish semantic prompt-injection
immunity or invoice accuracy; adversarial model evaluation requires a live model
and an independently labelled corpus. OCR confidence is not repurposed as invoice
confidence. Refusals and unreadable observations are surfaced explicitly.

## Tests and official references

```powershell
npm run check
docker compose -f compose.yaml -f infra/compose.invoice-tests.yaml up -d --no-deps --wait api worker
npm run test:invoices
docker compose up -d --no-deps --wait api worker
```

The acceptance script temporarily stops/restores the local worker for direct
reservation and lease tests. Run against local development data only. It writes
`test-results/invoice-acceptance.json`. CI runs it with the fake override, then
restores the base services. Unit tests cover missing/conflicting fields, evidence,
receipts, multiple invoices, continuing line items, overlap deduplication, failure
retry bounds, partial results and embedded instructions. Provider wire tests
exercise the real adapter using a substituted HTTP transport; this is distinct
from a live OpenAI call or an accuracy evaluation.

Official documentation verified for this implementation:
[Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
and [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create).
They document strict schema output and the separate refusal/incomplete/error
paths implemented here. Existing Node/Prisma/Zod/Decimal dependencies are retained;
native `fetch` implements the real provider adapter without adding an SDK.
