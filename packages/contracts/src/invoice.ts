import { z } from 'zod';

export const invoiceSchemaVersion = 'invoice-1.0' as const;
export const invoiceDecimal = z.string().regex(/^-?(?:0|[1-9]\d{0,25})(?:\.\d{1,12})?$/);
const evidence = z
  .object({ atomId: z.string().min(1).max(200), quote: z.string().min(1).max(2000) })
  .strict();
const candidate = z
  .object({
    raw: z.string().min(1).max(2000),
    normalized: z.string().max(2000).nullable(),
    evidence: z.array(evidence).min(1).max(20),
  })
  .strict();
export const extractedFieldSchema = z
  .object({
    raw: z.string().min(1).max(2000).nullable(),
    normalized: z.string().max(2000).nullable(),
    unavailableReason: z.enum(['missing', 'ambiguous', 'unreadable', 'unsupported']).nullable(),
    evidence: z.array(evidence).max(20),
    candidates: z.array(candidate).max(10),
  })
  .strict();
export const invoiceHeaderKeys = [
  'invoiceNumber',
  'invoiceDate',
  'supplierName',
  'customerName',
  'subtotal',
  'tax',
  'total',
  'currency',
] as const;
export const invoiceLineKeys = [
  'description',
  'code',
  'quantity',
  'unit',
  'unitPrice',
  'discount',
  'tax',
  'lineAmount',
] as const;
const header = Object.fromEntries(
  invoiceHeaderKeys.map((key) => [key, extractedFieldSchema]),
) as Record<(typeof invoiceHeaderKeys)[number], typeof extractedFieldSchema>;
const line = Object.fromEntries(
  invoiceLineKeys.map((key) => [key, extractedFieldSchema]),
) as Record<(typeof invoiceLineKeys)[number], typeof extractedFieldSchema>;
export const invoiceFragmentSchema = z
  .object({
    documentType: z.enum(['invoice', 'receipt']),
    isContinuation: z.boolean(),
    anchorIds: z.array(z.string().max(200)).max(20),
    fields: z.object(header).strict(),
    lineItems: z
      .array(
        z
          .object({
            anchorIds: z.array(z.string().max(200)).min(1).max(20),
            fields: z.object(line).strict(),
          })
          .strict(),
      )
      .max(200),
    warnings: z.array(z.string().max(300)).max(20),
  })
  .strict();
export const invoiceOutputSchema = z
  .object({
    schemaVersion: z.literal(invoiceSchemaVersion),
    classification: z.enum(['supported', 'unsupported', 'unreadable']),
    reason: z.string().max(500).nullable(),
    invoices: z.array(invoiceFragmentSchema).max(30),
  })
  .strict();
export type ExtractedField = z.infer<typeof extractedFieldSchema>;
export type InvoiceFragment = z.infer<typeof invoiceFragmentSchema>;
export type InvoiceOutput = z.infer<typeof invoiceOutputSchema>;
export const extractionStartSchema = z.object({ sourceJobId: z.uuid() }).strict();
export const INVOICE_QUEUE_NAME = 'invoice-extraction-v1';

/** Refinements live in Node business validation; this schema is provider compatible. */
export const invoiceJsonSchema = z.toJSONSchema(invoiceOutputSchema, {
  target: 'draft-2020-12',
  reused: 'ref',
});
