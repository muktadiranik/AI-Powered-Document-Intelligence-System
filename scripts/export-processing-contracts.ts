import { mkdir, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { format } from 'prettier';
import {
  processingRequestSchema,
  processingResponseSchema,
  unitTaskSchema,
  intermediateSchema,
  invoiceJsonSchema,
  invoiceDecimalJsonSchema,
  invoiceEvidenceJsonSchema,
  financialInvoiceSchema,
  financialFindingSchema,
  financialPolicySchema,
  comparisonProfileSchema,
  spreadsheetMappingSchema,
  reconciliationStartSchema,
  reconciliationTaskSchema,
  comparisonRecordSchema,
  correctionRequestSchema,
} from '@docintel/contracts';
const directory = 'packages/contracts/processing/v2';
const formatted = (value: unknown) =>
  format(JSON.stringify(value), { parser: 'json', printWidth: 100 });
await mkdir(directory, { recursive: true });
for (const [name, schema] of Object.entries({
  request: processingRequestSchema,
  response: processingResponseSchema,
  task: unitTaskSchema,
  'cache-evict': z
    .object({
      contractVersion: z.literal('2.0'),
      unitId: z.uuid(),
      attemptId: z.uuid(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  cancel: z
    .object({ contractVersion: z.literal('2.0'), unitId: z.uuid(), attemptId: z.uuid() })
    .strict(),
})) {
  await writeFile(
    `${directory}/${name}.schema.json`,
    await formatted(z.toJSONSchema(schema, { target: 'draft-2020-12' })),
  );
}
await mkdir('packages/contracts/ir/v1', { recursive: true });
await writeFile(
  'packages/contracts/ir/v1/intermediate.schema.json',
  await formatted(z.toJSONSchema(intermediateSchema, { target: 'draft-2020-12' })),
);
await mkdir('packages/contracts/invoice/v1', { recursive: true });
await writeFile(
  'packages/contracts/invoice/v1/output.schema.json',
  await formatted(invoiceJsonSchema),
);
await mkdir('packages/contracts/financial/v1', { recursive: true });
await mkdir('packages/contracts/invoice/v2', { recursive: true });
await writeFile(
  'packages/contracts/invoice/v2/output.schema.json',
  await formatted(invoiceDecimalJsonSchema),
);
await mkdir('packages/contracts/invoice/v3', { recursive: true });
await writeFile(
  'packages/contracts/invoice/v3/output.schema.json',
  await formatted(invoiceEvidenceJsonSchema),
);
for (const [name, schema] of Object.entries({
  input: financialInvoiceSchema,
  finding: financialFindingSchema,
  policy: financialPolicySchema,
}))
  await writeFile(
    `packages/contracts/financial/v1/${name}.schema.json`,
    await formatted(z.toJSONSchema(schema, { target: 'draft-2020-12', reused: 'ref' })),
  );
await mkdir('packages/contracts/reconciliation/v1', { recursive: true });
for (const [name, schema] of Object.entries({
  profile: comparisonProfileSchema,
  mapping: spreadsheetMappingSchema,
  request: reconciliationStartSchema,
  task: reconciliationTaskSchema,
  record: comparisonRecordSchema,
  correction: correctionRequestSchema,
}))
  await writeFile(
    `packages/contracts/reconciliation/v1/${name}.schema.json`,
    await formatted(z.toJSONSchema(schema, { target: 'draft-2020-12', reused: 'ref' })),
  );
