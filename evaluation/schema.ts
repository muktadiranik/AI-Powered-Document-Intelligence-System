import { z } from 'zod';
export const headerNames = [
  'invoiceNumber',
  'invoiceDate',
  'supplierName',
  'customerName',
  'subtotal',
  'tax',
  'total',
  'currency',
] as const;
export const lineNames = [
  'description',
  'code',
  'quantity',
  'unit',
  'unitPrice',
  'discount',
  'tax',
  'lineAmount',
] as const;
const labelBase = z.object({
  candidates: z.array(z.string()).default([]),
  evidence: z.array(z.string()).default([]),
});
export const labelSchema = z.discriminatedUnion('state', [
  labelBase
    .extend({
      state: z.literal('present'),
      value: z.string(),
      evidence: z.array(z.string()).min(1),
    })
    .strict(),
  labelBase.extend({ state: z.literal('missing'), value: z.null() }).strict(),
  labelBase.extend({ state: z.literal('uncertain'), value: z.null() }).strict(),
  labelBase.extend({ state: z.literal('unsupported'), value: z.null() }).strict(),
]);
export const invoiceLabelSchema = z
  .object({
    id: z.string(),
    category: z.enum(['invoice', 'receipt', 'credit_note', 'unsupported']),
    units: z.array(z.string()).min(1),
    headers: z.record(z.string(), labelSchema),
    lines: z.array(
      z.object({ id: z.string(), fields: z.record(z.string(), labelSchema) }).strict(),
    ),
  })
  .strict();
export const documentLabelSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]+$/),
    path: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    format: z.enum(['pdf', 'jpeg', 'png', 'tiff', 'xlsx', 'xls', 'csv']),
    quality: z.enum(['digital', 'scanned', 'mixed', 'poor', 'invalid']),
    category: z.string(),
    split: z.enum(['development', 'held_out']),
    templateFamily: z.string(),
    nearDuplicateGroup: z.string(),
    provenance: z
      .object({
        kind: z.enum(['synthetic', 'representative_business']),
        source: z.string(),
        license: z.string(),
        author: z.string(),
        annotationVersion: z.string(),
        reviewedBy: z.array(z.string()),
        generatedBy: z.string().nullable(),
      })
      .strict(),
    annotationComplete: z.boolean(),
    expectedStatus: z.enum(['succeeded', 'partially_succeeded', 'failed']),
    invoices: z.array(invoiceLabelSchema),
    transcripts: z.array(z.object({ unit: z.string(), text: z.string() }).strict()),
    notes: z.array(z.string()),
  })
  .strict();
export const datasetSchema = z
  .object({
    schemaVersion: z.literal('evaluation-dataset-1.0'),
    id: z.string(),
    version: z.string(),
    policyVersion: z.literal('evaluation-policy-1.0'),
    documents: z.array(documentLabelSchema).min(1),
  })
  .strict();
const predictedInvoice = z
  .object({
    id: z.string(),
    units: z.array(z.string()),
    headers: z.record(z.string(), z.string().nullable()),
    lines: z.array(
      z.object({ id: z.string(), fields: z.record(z.string(), z.string().nullable()) }).strict(),
    ),
  })
  .strict();
export const predictionSchema = z
  .object({
    schemaVersion: z.literal('evaluation-predictions-1.0'),
    datasetSha256: z.string(),
    provider: z.object({
      name: z.string(),
      model: z.string(),
      promptVersion: z.string(),
      schemaVersion: z.string(),
      configuration: z.record(z.string(), z.unknown()),
    }),
    documents: z.array(
      z
        .object({
          id: z.string(),
          attempted: z.boolean(),
          status: z.enum(['succeeded', 'partially_succeeded', 'failed', 'not_run']),
          error: z.string().nullable(),
          invoices: z.array(predictedInvoice),
          usage: z
            .object({
              inputTokens: z.number().int().nonnegative(),
              outputTokens: z.number().int().nonnegative(),
              estimatedCostUsd: z.string().nullable(),
              billedCostUsd: z.string().nullable(),
            })
            .nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type Dataset = z.infer<typeof datasetSchema>;
export type LabelDocument = z.infer<typeof documentLabelSchema>;
export type LabelInvoice = z.infer<typeof invoiceLabelSchema>;
export type Predictions = z.infer<typeof predictionSchema>;
export type PredictedInvoice = Predictions['documents'][number]['invoices'][number];
