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

// A versioned provider-wire refinement; the public invoice-1.0 representation
// remains compatible. Preserve v1 above for historical schema hashes/checkpoints.
const numericField = extractedFieldSchema.extend({
  normalized: invoiceDecimal.nullable(),
  candidates: z.array(candidate.extend({ normalized: invoiceDecimal.nullable() })).max(10),
});
const numericHeaders = new Set<string>(['subtotal', 'tax', 'total']);
const numericLines = new Set<string>(['quantity', 'unitPrice', 'discount', 'tax', 'lineAmount']);
export const invoiceDecimalOutputSchema = invoiceOutputSchema
  .extend({
    invoices: z
      .array(
        invoiceFragmentSchema.extend({
          fields: z
            .object(
              Object.fromEntries(
                invoiceHeaderKeys.map((key) => [
                  key,
                  numericHeaders.has(key) ? numericField : extractedFieldSchema,
                ]),
              ) as typeof header,
            )
            .strict(),
          lineItems: z
            .array(
              z
                .object({
                  anchorIds: z.array(z.string().max(200)).min(1).max(20),
                  fields: z
                    .object(
                      Object.fromEntries(
                        invoiceLineKeys.map((key) => [
                          key,
                          numericLines.has(key) ? numericField : extractedFieldSchema,
                        ]),
                      ) as typeof line,
                    )
                    .strict(),
                })
                .strict(),
            )
            .max(200),
        }),
      )
      .max(30),
  })
  .strict();
export const invoiceDecimalJsonSchema = z.toJSONSchema(invoiceDecimalOutputSchema, {
  target: 'draft-2020-12',
  reused: 'ref',
});

/** v3 template: one shared definition for both evidence and grouping anchors.
 * Providers bind it to the current chunk's source IDs before making a request.
 * v1/v2 schema objects and their historical hashes remain unchanged.
 */
export const invoiceEvidenceJsonSchema = structuredClone(invoiceDecimalJsonSchema);
function sourceReferences(value: unknown) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach(sourceReferences);
    return;
  }
  const node = value as Record<string, unknown>;
  const properties = node['properties'] as Record<string, unknown> | undefined;
  if (properties?.['atomId']) properties['atomId'] = { $ref: '#/$defs/sourceAtomId' };
  if (properties?.['anchorIds']) {
    const anchors = properties['anchorIds'] as Record<string, unknown>;
    anchors['items'] = { $ref: '#/$defs/sourceAtomId' };
  }
  Object.values(node).forEach(sourceReferences);
}
sourceReferences(invoiceEvidenceJsonSchema);
invoiceEvidenceJsonSchema.$defs = {
  ...invoiceEvidenceJsonSchema.$defs,
  sourceAtomId: { type: 'string', minLength: 1, maxLength: 200 },
};

export function bindInvoiceEvidenceSchema(atomIds: readonly string[]) {
  const ids = [...new Set(atomIds)];
  // Leave headroom under the provider's 1,000-enum-value limit for other enums.
  z.array(z.string().min(1).max(200))
    .max(900)
    .refine(
      (values) => values.reduce((total, id) => total + id.length, 0) <= 64000,
      'Source enum exceeds bounded input size',
    )
    .parse(ids);
  const schema = structuredClone(invoiceEvidenceJsonSchema);
  if (!ids.length) return schema; // Empty chunks still cannot pass source validation with evidence.
  // At most 250 strings per enum avoids the provider's large-enum string limit.
  const groups = Array.from({ length: Math.ceil(ids.length / 250) }, (_, i) => ({
    type: 'string' as const,
    enum: ids.slice(i * 250, (i + 1) * 250),
  }));
  schema.$defs!['sourceAtomId'] = groups.length === 1 ? groups[0]! : { anyOf: groups };
  return schema;
}
