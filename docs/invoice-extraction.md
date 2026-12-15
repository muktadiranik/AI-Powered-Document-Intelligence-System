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

For real inference, set `LLM_PROVIDER=openai`, `LLM_API_KEY`, and `LLM_MODEL` to an
operator-selected model supporting structured output. Configure current positive
`LLM_INPUT_USD_PER_MILLION`, `LLM_OUTPUT_USD_PER_MILLION`, `LLM_RUN_BUDGET_USD`
and `LLM_DAILY_BUDGET_USD`. No model, price or benchmark is guessed. Recreate API
and worker after editing `.env`:

```powershell
docker compose up -d --no-deps --wait api worker
```

Concurrency (1–4), per-call timeout (1–120 seconds), maximum output tokens
(256–16,000), maximum input bytes and attempts (1–3) are configurable. Each run
snapshots policy. The adapter uses the fixed HTTPS OpenAI Responses endpoint,
strict `text.format` JSON Schema, `store:false`, no tools, and no conversation
history. There is no document-selected URL or endpoint override. Prompt, schema,
provider adapter, configured model and actual returned model/response ID are
recorded alongside input/prompt/schema hashes and available usage.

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
