import { z } from 'zod';
const decimal = z.string().regex(/^-?(?:0|[1-9]\d{0,25})(?:\.\d{1,12})?$/);
const tolerance = z.string().regex(/^(?:0|[1-9]\d{0,25})(?:\.\d{1,12})?$/);
export const comparisonFields = [
  'invoiceNumber',
  'supplier',
  'supplierIdentity',
  'customer',
  'date',
  'currency',
  'subtotal',
  'tax',
  'total',
] as const;
export const comparisonLineFields = [
  'code',
  'description',
  'unit',
  'quantity',
  'unitPrice',
  'tax',
  'amount',
] as const;
const field = z.enum(comparisonFields);
export const comparisonEvidenceSchema = z
  .object({
    id: z.string().max(240),
    documentId: z.uuid(),
    versionId: z.uuid().nullable(),
    artifactId: z.uuid().nullable(),
    locator: z.record(z.string(), z.unknown()),
    quote: z.string().max(4000),
  })
  .strict();
export const comparisonValueSchema = z
  .object({
    raw: z.string().max(4000).nullable(),
    value: z.string().max(4000).nullable(),
    unavailableReason: z.string().max(300).nullable(),
    evidence: z.array(comparisonEvidenceSchema).max(100),
  })
  .strict();
const headers = Object.fromEntries(
  comparisonFields.map((k) => [k, comparisonValueSchema]),
) as Record<(typeof comparisonFields)[number], typeof comparisonValueSchema>;
const lineFields = Object.fromEntries(
  comparisonLineFields.map((k) => [k, comparisonValueSchema]),
) as Record<(typeof comparisonLineFields)[number], typeof comparisonValueSchema>;
export const comparisonRecordSchema = z
  .object({
    id: z.string().max(240),
    documentId: z.uuid(),
    versionId: z.uuid().nullable(),
    memberIds: z.array(z.string().max(240)).min(1).max(2000),
    fields: z.object(headers).strict(),
    lines: z
      .array(z.object({ id: z.string().max(240), fields: z.object(lineFields).strict() }).strict())
      .max(2000),
    warnings: z.array(z.string().max(300)).max(100),
  })
  .strict();
export const comparisonProfileSchema = z
  .object({
    schemaVersion: z.literal('comparison-profile-1.0'),
    name: z.string().min(1).max(100),
    version: z.number().int().positive(),
    normalization: z
      .object({
        version: z.literal('normalization-1.0'),
        nfkc: z.boolean(),
        trim: z.boolean(),
        collapseWhitespace: z.boolean(),
        caseFold: z.enum(['none', 'upper', 'lower']),
        identifierSeparators: z.enum(['preserve', 'remove_spaces_hyphens']),
      })
      .strict(),
    businessKey: z
      .array(z.enum(['invoiceNumber', 'supplier', 'supplierIdentity', 'customer']))
      .min(1)
      .max(4),
    fields: z
      .array(z.object({ field, required: z.boolean(), tolerance }).strict())
      .min(1)
      .max(9),
    dateToleranceDays: z.number().int().min(0).max(31),
    fuzzy: z
      .object({
        enabled: z.boolean(),
        nameThreshold: z.number().min(0.5).max(1),
        maxProposals: z.number().int().min(1).max(20000),
      })
      .strict(),
    aggregation: z
      .object({
        side: z.enum(['left', 'right']),
        groupBy: z.array(field).min(1).max(9),
        sumFields: z
          .array(z.enum(['subtotal', 'tax', 'total']))
          .min(1)
          .max(3),
        lineItems: z.literal('concatenate'),
        allowDuplicateRows: z.boolean(),
      })
      .strict()
      .nullable(),
    lineItems: z
      .object({
        enabled: z.boolean(),
        fallback: z.enum(['none', 'exact_description']),
        aggregation: z.enum(['none', 'sum_same_key']),
        fields: z
          .array(
            z
              .object({ field: z.enum(comparisonLineFields), required: z.boolean(), tolerance })
              .strict(),
          )
          .max(7),
      })
      .strict(),
    exchangeRates: z
      .array(
        z
          .object({
            from: z.string().regex(/^[A-Z]{3}$/),
            to: z.string().regex(/^[A-Z]{3}$/),
            rate: decimal,
            source: z.string().min(1).max(300),
            effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          })
          .strict(),
      )
      .max(20),
    rounding: z
      .object({
        mode: z.enum(['half_even', 'half_up']),
        currencyPrecision: z.record(z.string().regex(/^[A-Z]{3}$/), z.number().int().min(0).max(4)),
      })
      .strict(),
    maxRecordsPerSide: z.number().int().min(1).max(2000),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (
      !p.businessKey.includes('invoiceNumber') ||
      new Set(p.businessKey).size !== p.businessKey.length
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Business key requires a unique invoiceNumber component',
      });
    if (
      new Set(p.fields.map((r) => r.field)).size !== p.fields.length ||
      !['invoiceNumber', 'currency', 'total'].every((k) =>
        p.fields.some((r) => r.field === k && r.required),
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Unique field rules must require invoiceNumber, currency and total',
      });
    if (
      p.aggregation &&
      (!p.aggregation.groupBy.includes('currency') ||
        !p.businessKey.every((k) => p.aggregation!.groupBy.includes(k)) ||
        new Set(p.aggregation.groupBy).size !== p.aggregation.groupBy.length ||
        new Set(p.aggregation.sumFields).size !== p.aggregation.sumFields.length)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Aggregation must include the business key and currency with unique fields',
      });
    if (new Set(p.lineItems.fields.map((r) => r.field)).size !== p.lineItems.fields.length)
      ctx.addIssue({ code: 'custom', message: 'Line rules must be unique' });
    if (p.lineItems.enabled && !p.lineItems.fields.some((r) => r.field === 'amount' && r.required))
      ctx.addIssue({
        code: 'custom',
        message: 'Enabled line comparison must require a line amount rule',
      });
    const dates = p.exchangeRates.map((r) => `${r.from}:${r.to}:${r.effectiveDate}`);
    if (
      new Set(dates).size !== dates.length ||
      p.exchangeRates.some(
        (r) =>
          r.from === r.to ||
          r.rate.startsWith('-') ||
          /^0(?:\.0+)?$/.test(r.rate) ||
          Number.isNaN(Date.parse(r.effectiveDate)) ||
          new Date(r.effectiveDate).toISOString().slice(0, 10) !== r.effectiveDate ||
          r.effectiveDate.startsWith('0000'),
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'FX requires unique, positive, sourced, dated rates between different currencies',
      });
  });
const selector = z.union([
  z.object({ column: z.number().int().min(1).max(512) }).strict(),
  z.object({ header: z.string().min(1).max(200) }).strict(),
]);
const columns = z
  .object(
    Object.fromEntries(
      [...comparisonFields, ...comparisonLineFields].map((k) => [k, selector.nullable()]),
    ) as Record<
      (typeof comparisonFields)[number] | (typeof comparisonLineFields)[number],
      z.ZodNullable<typeof selector>
    >,
  )
  .strict();
export const spreadsheetMappingSchema = z
  .object({
    sheetOrdinal: z.number().int().positive(),
    headerRow: z.number().int().min(0),
    columns,
    numberLocale: z.enum(['canonical', 'en-US', 'de-DE', 'fr-FR']),
    dateOrder: z.enum(['iso', 'dmy', 'mdy']),
    rowsAre: z.enum(['invoice_records', 'line_records']),
  })
  .strict()
  .superRefine((mapping, ctx) => {
    if (mapping.headerRow === 0 && Object.values(mapping.columns).some((s) => s && 'header' in s))
      ctx.addIssue({
        code: 'custom',
        message: 'Headerless sources require numeric column selectors',
      });
  });
export const reconciliationSourceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('invoice_versions'),
      documentId: z.uuid(),
      versionIds: z.array(z.uuid()).min(1).max(100),
    })
    .strict(),
  z
    .object({
      kind: z.literal('spreadsheet'),
      documentId: z.uuid(),
      processingJobId: z.uuid(),
      mapping: spreadsheetMappingSchema,
    })
    .strict(),
]);
export const reconciliationStartSchema = z
  .object({
    profileId: z.uuid(),
    left: z.array(reconciliationSourceSchema).min(1).max(10),
    right: z.array(reconciliationSourceSchema).min(1).max(10),
    recalculatesJobId: z.uuid().nullable(),
  })
  .strict();
export const reconciliationTaskSchema = z
  .object({
    contractVersion: z.literal('reconciliation-task-1.0'),
    organizationId: z.uuid(),
    jobId: z.uuid(),
    processingJobId: z.uuid(),
    requestId: z.uuid(),
    generation: z.number().int().nonnegative(),
  })
  .strict();
export const reconciliationStatusSchema = z.enum([
  'matched',
  'mismatched',
  'missing_from_left',
  'missing_from_right',
  'ambiguous',
  'duplicate_candidate',
  'insufficient_evidence',
]);
const correctionValue = z
  .object({
    raw: z.string().min(1).max(2000).nullable(),
    value: z.string().min(1).max(2000).nullable(),
    evidenceIds: z.array(z.uuid()).min(1).max(20),
    unavailableReason: z.enum(['missing', 'ambiguous', 'unreadable', 'unsupported']).nullable(),
  })
  .strict();
export const correctionRequestSchema = z
  .object({
    fromVersionId: z.uuid(),
    expectedRevision: z.number().int().nonnegative().optional(),
    reason: z.string().min(1).max(1000),
    fields: z.partialRecord(
      z.enum([
        'invoiceNumber',
        'invoiceDate',
        'supplierName',
        'customerName',
        'currency',
        'subtotal',
        'tax',
        'total',
      ]),
      correctionValue,
    ),
    lineItems: z
      .array(
        z
          .object({
            lineItemId: z.uuid(),
            fields: z.partialRecord(
              z.enum([
                'description',
                'code',
                'quantity',
                'unit',
                'unitPrice',
                'discount',
                'tax',
                'lineAmount',
              ]),
              correctionValue,
            ),
          })
          .strict(),
      )
      .max(200)
      .default([]),
  })
  .strict();
export type ComparisonProfile = z.infer<typeof comparisonProfileSchema>;
export type ComparisonValue = z.infer<typeof comparisonValueSchema>;
export type ComparisonEvidence = z.infer<typeof comparisonEvidenceSchema>;
export type ComparisonRecord = z.infer<typeof comparisonRecordSchema>;
export type SpreadsheetMapping = z.infer<typeof spreadsheetMappingSchema>;
export type ReconciliationSource = z.infer<typeof reconciliationSourceSchema>;
export type ReconciliationTask = z.infer<typeof reconciliationTaskSchema>;
export type ReconciliationStatus = z.infer<typeof reconciliationStatusSchema>;
export type ReconciliationStart = z.infer<typeof reconciliationStartSchema>;
export const RECONCILIATION_QUEUE_NAME = 'reconciliation-v1';
