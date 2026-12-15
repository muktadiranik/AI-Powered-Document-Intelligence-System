import { z } from 'zod';
import {
  pageQuerySchema,
  reviewStatuses,
  publicInvoiceSchema,
  publicVersionSchema,
  publicLineSchema,
  publicFindingSchema,
} from './api.js';
import { extractedFieldSchema } from './invoice.js';
import {
  comparisonEvidenceSchema,
  comparisonValueSchema,
  reconciliationStatusSchema,
} from './reconciliation.js';
export const documentListQuerySchema = pageQuerySchema
  .extend({
    q: z.string().trim().max(200).optional(),
    status: z.string().max(40).optional(),
    reviewStatus: reviewStatuses.optional(),
    format: z.enum(['pdf', 'jpeg', 'png', 'tiff', 'xlsx', 'xls', 'csv']).optional(),
  })
  .strict();
export const invoiceListQuerySchema = pageQuerySchema
  .extend({
    reviewStatus: reviewStatuses.optional(),
    documentId: z.uuid().optional(),
    needsAttention: z.enum(['true', 'false']).optional(),
  })
  .strict();
export const evidenceQuerySchema = pageQuerySchema
  .extend({
    id: z.uuid().optional(),
    fieldPath: z.string().min(1).max(240).optional(),
    lineItemId: z.uuid().optional(),
  })
  .strict();
export const previewQuerySchema = pageQuerySchema
  .extend({
    sheetId: z.uuid().optional(),
    pageId: z.uuid().optional(),
    row: z.coerce.number().int().min(1).max(500000).optional(),
  })
  .strict();
export const storedFieldsSchema = z
  .object({
    extracted: z.record(z.string(), extractedFieldSchema).optional().default({}),
    controlledFixture: z.boolean().optional(),
    synthetic: z.boolean().optional(),
  })
  .passthrough();
export const versionViewSchema = publicVersionSchema.extend({
  invoiceDate: z.string().nullable(),
  supplier: z.object({ name: z.string().nullable().optional() }).passthrough().nullable(),
  customer: z.object({ name: z.string().nullable().optional() }).passthrough().nullable(),
  fields: storedFieldsSchema,
  grouping: z.record(z.string(), z.unknown()),
  completeness: z.string(),
  origin: z.string(),
  createdAt: z.string(),
});
export const invoiceSummaryVersionSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  currency: z.string().nullable(),
  total: z.string().nullable(),
  supplier: z.object({ name: z.string().nullable().optional() }).passthrough().nullable(),
  customer: z.object({ name: z.string().nullable().optional() }).passthrough().nullable(),
  completeness: z.string(),
  fields: storedFieldsSchema,
  grouping: z.record(z.string(), z.unknown()),
  validationFinding_extractionVersion: z
    .array(z.object({ outcome: z.string(), severity: z.string(), reviewRequired: z.boolean() }))
    .default([]),
});
export const invoiceListItemSchema = publicInvoiceSchema.extend({
  document: z.object({ name: z.string(), status: z.string(), currentJobId: z.uuid().nullable() }),
  extractionVersion_invoice: z.array(invoiceSummaryVersionSchema),
});
export const invoiceDetailSchema = publicInvoiceSchema.extend({
  currentVersion: versionViewSchema.nullable(),
});
export const lineViewSchema = publicLineSchema.extend({
  description: z.string().nullable(),
  code: z.string().nullable(),
  unit: z.string().nullable(),
  fields: storedFieldsSchema,
});
export const findingViewSchema = publicFindingSchema.extend({
  affectedFields: z.array(z.string()),
  evidence: z.unknown(),
});
export const sourceSheetSchema = z
  .object({
    id: z.uuid(),
    documentId: z.uuid(),
    ordinal: z.number().int(),
    name: z.string(),
    rowCount: z.number().int().nullable(),
    columnCount: z.number().int().nullable(),
    hidden: z.boolean(),
  })
  .passthrough();
export const previewMetadataSchema = z.object({
  id: z.uuid(),
  documentId: z.uuid(),
  pageId: z.uuid().nullable(),
  sheetId: z.uuid().nullable(),
  locator: z.record(z.string(), z.unknown()).nullable(),
  kind: z.string(),
  createdAt: z.string(),
  page: z.object({ ordinal: z.number(), kind: z.string() }).nullable(),
  sheet: z.object({ ordinal: z.number(), name: z.string() }).nullable(),
});
export const differenceViewSchema = z.object({
  required: z.boolean(),
  field: z.string(),
  status: z.string(),
  left: comparisonValueSchema,
  right: comparisonValueSchema,
  comparedRight: z.string().nullable(),
  difference: z.string().nullable(),
  tolerance: z.string(),
  reason: z.string(),
  exchangeRate: z.unknown(),
});
export const reconciliationResultViewSchema = z
  .object({
    id: z.uuid(),
    status: reconciliationStatusSchema,
    details: z
      .object({
        status: reconciliationStatusSchema,
        leftIds: z.array(z.string()),
        rightIds: z.array(z.string()),
        reasons: z.array(z.string()),
        differences: z.array(differenceViewSchema),
        lineDifferences: z.array(differenceViewSchema),
        evidence: z.array(comparisonEvidenceSchema),
      })
      .passthrough(),
  })
  .passthrough();
export const reconciliationViewSchema = z
  .object({
    id: z.uuid(),
    status: z.string(),
    createdAt: z.string(),
    processingJobId: z.uuid().nullable(),
    staleAt: z.string().nullable(),
    stale: z.boolean().optional(),
    recalculatesJobId: z.uuid().nullable(),
    summary: z
      .object({
        counts: z.record(z.string(), z.number()),
        verifiedTotals: z
          .record(
            z.string(),
            z.object({
              left: z.string(),
              right: z.string(),
              leftRecords: z.number(),
              rightRecords: z.number(),
            }),
          )
          .nullable(),
      })
      .passthrough()
      .nullable(),
    failure: z.unknown().optional(),
    leftSources: z.array(z.unknown()).optional(),
    rightSources: z.array(z.unknown()).optional(),
  })
  .passthrough();
export const ambiguityReviewRequestSchema = z
  .object({
    decision: z.enum([
      'investigate',
      'source_correction_required',
      'no_match',
      'candidate_proposed',
    ]),
    reason: z.string().trim().min(1).max(1000),
    leftId: z.string().max(240).nullable(),
    rightId: z.string().max(240).nullable(),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.decision === 'candidate_proposed' && (!v.leftId || !v.rightId))
      c.addIssue({ code: 'custom', path: ['leftId'], message: 'Select both candidate records' });
  });
export const auditViewSchema = z
  .object({
    id: z.uuid(),
    actorId: z.uuid().nullable(),
    createdAt: z.string(),
    action: z.string(),
    resourceId: z.string(),
    metadata: z.record(z.string(), z.unknown()),
  })
  .passthrough();
export type InvoiceView = z.infer<typeof invoiceDetailSchema>;
export type VersionView = z.infer<typeof versionViewSchema>;
export type LineView = z.infer<typeof lineViewSchema>;
export type PreviewMetadata = z.infer<typeof previewMetadataSchema>;
