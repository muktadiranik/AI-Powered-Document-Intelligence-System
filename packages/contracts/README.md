# Contracts

Cross-document jobs use [reconciliation v1](reconciliation/v1/request.schema.json)
with [immutable comparison profiles](reconciliation/v1/profile.schema.json), sheet
mappings, task/record schemas and typed correction requests. See the
[reconciliation guide](../../docs/reconciliation.md).

Invoice observations use [invoice-1.0](invoice/v1/output.schema.json), generated
from [runtime schemas](src/invoice.ts). Field objects carry nullable raw/normalized
values, unavailable reasons, evidence and candidates. See the
[invoice guide](../../docs/invoice-extraction.md). Run `npm run contracts:export`
to regenerate versioned JSON Schemas.

Document adapters produce [IR v1](ir/v1/intermediate.schema.json), validated by
TypeScript runtime schemas and Python models. The worker checks document/unit IDs
and schema after verifying artifact bytes. See [adapter contracts](../../docs/document-adapters.md).

Public REST contracts and BullMQ payloads use the runtime Zod schemas in `src/index.ts` and `src/processing.ts`.
The implemented REST surface is documented in [OpenAPI v1](public/v1/openapi.yaml).
Upload and run operations are described in the [ingestion extension](public/v1/ingestion.openapi.yaml).
Private legacy diagnostics are versioned under `processing/v1`. The capabilities
JSON Schema is tested against the Python response and the TypeScript parser.
Bounded processing uses `processing/v2`: strict request/response/task/cancel JSON Schemas,
body-bound service JWTs, authorized object references and resource policies. Regenerate
them with `npx tsx scripts/export-processing-contracts.ts`; Python tests validate a
real envelope against the exported request schema and its Pydantic model.
Breaking changes require a new major contract and URL version. See
[processing scope and security boundaries](../../docs/ingestion.md).
