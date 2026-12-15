import { z } from 'zod';
export const apiErrorSchema = z
  .object({
    error: z
      .object({ code: z.string().min(1), message: z.string().min(1), requestId: z.uuid() })
      .strict(),
  })
  .strict();
export const apiIdSchema = z.uuid();
export const apiDecimalSchema = z.string().regex(/^-?(?:0|[1-9]\d{0,25})(?:\.\d{1,12})?$/);
export const pageQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    after: z.uuid().optional(),
  })
  .strict();
export const runHistoryQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    after: z.coerce.number().int().positive().max(2147483647).optional(),
  })
  .strict();
export const profileQuerySchema = pageQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  after: z.uuid().optional(),
});
export const jobStatuses = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'partial',
  'partially_succeeded',
  'cancelled',
]);
export const reviewStatuses = z.enum(['unreviewed', 'needs_review', 'approved', 'rejected']);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      !Number.isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v &&
      !v.startsWith('0000'),
  );
export const searchRequestSchema = z
  .object({
    query: z.string().trim().max(500).default(''),
    mode: z.enum(['keyword', 'semantic', 'hybrid']).default('keyword'),
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().max(4000).optional(),
    filters: z
      .object({
        documentId: z.uuid().optional(),
        invoiceNumber: z.string().min(1).max(200).optional(),
        supplier: z.string().min(1).max(200).optional(),
        customer: z.string().min(1).max(200).optional(),
        dateFrom: date.optional(),
        dateTo: date.optional(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .optional(),
        amountMin: apiDecimalSchema.optional(),
        amountMax: apiDecimalSchema.optional(),
        processingStatus: jobStatuses.optional(),
        reviewStatus: reviewStatuses.optional(),
      })
      .strict()
      .default({}),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.mode !== 'keyword' && !v.query)
      c.addIssue({ code: 'custom', message: 'Semantic/hybrid queries need nonempty text' });
    if (v.filters.dateFrom && v.filters.dateTo && v.filters.dateFrom > v.filters.dateTo)
      c.addIssue({ code: 'custom', message: 'Date range is reversed' });
  });
export const searchHitSchema = z
  .object({
    id: z.uuid(),
    documentId: z.uuid(),
    documentName: z.string(),
    invoiceId: z.uuid().nullable(),
    versionId: z.uuid().nullable(),
    invoiceNumber: z.string().nullable(),
    supplier: z.string().nullable(),
    customer: z.string().nullable(),
    date: z.string().nullable(),
    currency: z.string().nullable(),
    total: apiDecimalSchema.nullable(),
    processingStatus: jobStatuses,
    reviewStatus: z.string(),
    snippet: z.string(),
    score: z.number().finite(),
    source: z.record(z.string(), z.unknown()),
    embedding: z
      .object({
        provider: z.string(),
        model: z.string(),
        version: z.string(),
        dimensions: z.number().int(),
      })
      .nullable(),
  })
  .strict();
export const searchResponseSchema = z
  .object({
    status: z.enum(['ready', 'queued']),
    requestedMode: z.enum(['keyword', 'semantic', 'hybrid']),
    effectiveMode: z.enum(['keyword', 'semantic', 'hybrid']),
    queryJobId: z.uuid().nullable(),
    fallbackReason: z.string().nullable(),
    items: z.array(searchHitSchema),
    nextCursor: z.string().nullable(),
    indexing: z
      .object({
        currentDocuments: z.number().int(),
        pendingDocuments: z.number().int(),
        semanticDocuments: z.number().int(),
      })
      .strict(),
  })
  .strict();
export const reviewRequestSchema = z
  .object({
    versionId: z.uuid(),
    expectedRevision: z.number().int().nonnegative(),
    decision: z.enum(['approved', 'rejected', 'needs_review']),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
export const reindexRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(1000) })
  .strict();
export const previewRequestSchema = z
  .object({
    ordinal: z.number().int().min(1).max(1000),
    dpi: z.number().int().min(72).max(144).default(100),
  })
  .strict();
export const backgroundTaskSchema = z
  .object({
    contractVersion: z.literal('api-work-1.0'),
    organizationId: z.uuid(),
    jobId: z.uuid(),
    requestId: z.uuid(),
    generation: z.number().int().nonnegative(),
  })
  .strict();
export const API_WORK_QUEUE = 'api-work-v1';
export type SearchRequest = z.infer<typeof searchRequestSchema>;
export type SearchHit = z.infer<typeof searchHitSchema>;
export type SearchResponse = z.infer<typeof searchResponseSchema>;
export type BackgroundTask = z.infer<typeof backgroundTaskSchema>;

// Public DTOs intentionally expose no storage credentials, leases or service tokens.
export const publicDocumentSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    status: jobStatuses,
    reviewStatus: z.string(),
    createdAt: z.string(),
    currentJobId: z.uuid().nullable(),
  })
  .passthrough();
export const publicJobSchema = z
  .object({ id: z.uuid(), status: jobStatuses, kind: z.string(), errorCode: z.string().nullable() })
  .passthrough();
export const publicInvoiceSchema = z
  .object({
    id: z.uuid(),
    documentId: z.uuid(),
    revision: z.number().int(),
    reviewStatus: reviewStatuses,
    effectiveVersion: z.number().int(),
  })
  .passthrough();
export const publicVersionSchema = z
  .object({
    id: z.uuid(),
    invoiceId: z.uuid(),
    documentId: z.uuid(),
    version: z.number().int(),
    invoiceNumber: z.string().nullable(),
    currency: z.string().nullable(),
    subtotal: apiDecimalSchema.nullable(),
    tax: apiDecimalSchema.nullable(),
    total: apiDecimalSchema.nullable(),
    fields: z.record(z.string(), z.unknown()),
  })
  .passthrough();
export const publicLineSchema = z
  .object({
    id: z.uuid(),
    extractionVersionId: z.uuid(),
    ordinal: z.number().int(),
    quantity: apiDecimalSchema.nullable(),
    unitPrice: apiDecimalSchema.nullable(),
    discount: apiDecimalSchema.nullable(),
    tax: apiDecimalSchema.nullable(),
    lineAmount: apiDecimalSchema.nullable(),
  })
  .passthrough();
export const publicEvidenceSchema = z
  .object({
    id: z.uuid(),
    extractionVersionId: z.uuid(),
    artifactId: z.uuid(),
    fieldPath: z.string(),
    locator: z.record(z.string(), z.unknown()),
    quote: z.string().nullable(),
    sourceChecksum: z.string(),
  })
  .passthrough();
export const publicFindingSchema = z
  .object({
    id: z.uuid(),
    extractionVersionId: z.uuid(),
    code: z.string(),
    ruleVersion: z.string(),
    outcome: z.string(),
    severity: z.string(),
    reviewRequired: z.boolean(),
    expected: apiDecimalSchema.nullable(),
    observed: apiDecimalSchema.nullable(),
    delta: apiDecimalSchema.nullable(),
    tolerance: apiDecimalSchema.nullable(),
    details: z.record(z.string(), z.unknown()),
  })
  .passthrough();
export const publicAttemptSchema = z
  .object({
    id: z.uuid(),
    jobId: z.uuid(),
    number: z.number().int(),
    status: jobStatuses,
    errorCode: z.string().nullable(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .passthrough();
export const publicReviewSchema = z
  .object({
    id: z.uuid(),
    invoiceId: z.uuid(),
    versionId: z.uuid(),
    actorId: z.uuid(),
    decision: reviewStatuses,
    previousStatus: z.string(),
    reason: z.string(),
    createdAt: z.string(),
  })
  .passthrough();
export const publicCorrectionSchema = z
  .object({
    id: z.uuid(),
    invoiceId: z.uuid(),
    fromVersionId: z.uuid(),
    toVersionId: z.uuid(),
    actorId: z.uuid(),
    reason: z.string(),
    createdAt: z.string(),
    patch: z.record(z.string(), z.unknown()),
  })
  .passthrough();
export const pagedSchema = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() }).passthrough();
