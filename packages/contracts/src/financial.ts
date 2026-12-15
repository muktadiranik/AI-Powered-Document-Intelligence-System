import { z } from 'zod';

const ids = z.array(z.string().min(1).max(200)).max(100);
export const financialFactSchema = z
  .object({
    value: z.string().max(2000).nullable(),
    raw: z.string().max(2000).nullable(),
    evidence: ids,
  })
  .strict();
export const financialNumberSchema = financialFactSchema
  .extend({ currency: financialFactSchema.nullable() })
  .strict();
export const financialLineSchema = z
  .object({
    id: z.string().min(1).max(200),
    quantity: financialNumberSchema,
    unitPrice: financialNumberSchema,
    amount: financialNumberSchema,
    discount: financialNumberSchema,
    discountRate: financialNumberSchema,
    tax: financialNumberSchema,
    taxRate: financialNumberSchema,
    priceBasis: financialFactSchema,
    quantityPriceBasis: financialFactSchema,
    amountBasis: financialFactSchema,
    discountKind: financialFactSchema,
    discountBasis: financialFactSchema,
    taxBasis: financialFactSchema,
  })
  .strict();
export const financialInvoiceSchema = z
  .object({
    schemaVersion: z.literal('financial-input-1.0'),
    organizationId: z.uuid(),
    invoiceId: z.uuid(),
    versionId: z.uuid(),
    invoiceNumber: financialFactSchema,
    invoiceDate: financialFactSchema,
    supplierName: financialFactSchema,
    supplierIdentity: financialFactSchema,
    customerName: financialFactSchema,
    currency: financialFactSchema,
    subtotal: financialNumberSchema,
    tax: financialNumberSchema,
    total: financialNumberSchema,
    discount: financialNumberSchema,
    discountRate: financialNumberSchema,
    charges: financialNumberSchema,
    rounding: financialNumberSchema,
    taxRate: financialNumberSchema,
    lines: z.array(financialLineSchema).max(2000),
    conventions: z
      .object({
        documentKind: financialFactSchema,
        signConvention: financialFactSchema,
        taxMode: financialFactSchema,
        subtotalBasis: financialFactSchema,
        subtotalScope: financialFactSchema,
        linesComplete: financialFactSchema,
        adjustmentsComplete: financialFactSchema,
        discountKind: financialFactSchema,
        discountBasis: financialFactSchema,
        chargesKind: financialFactSchema,
        roundingKind: financialFactSchema,
        taxBasis: financialFactSchema,
        roundingStage: financialFactSchema,
      })
      .strict(),
  })
  .strict();
const nonnegative = z.string().regex(/^(?:0|[1-9]\d{0,25})(?:\.\d{1,12})?$/);
export const financialPolicySchema = z
  .object({
    version: z.string().min(1).max(100),
    currencyPrecision: z.record(z.string().regex(/^[A-Z]{3}$/), z.number().int().min(0).max(4)),
    roundingMode: z.enum(['half_up', 'half_even', 'down', 'up', 'floor', 'ceil']),
    taxBaseRounding: z.enum(['unrounded', 'currency']),
    lineTotalRounding: z.enum(['combined', 'components']),
    defaultTolerance: nonnegative,
    tolerances: z.record(z.string().max(100), nonnegative),
    requiredFields: z
      .array(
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
      )
      .max(8),
    duplicateDateDays: z.number().int().min(0).max(31),
    duplicateNameThreshold: z.number().min(0.5).max(1),
  })
  .strict();
export const financialFindingSchema = z
  .object({
    ruleCode: z.string(),
    ruleVersion: z.literal('financial-rules-1.0'),
    policyVersion: z.string(),
    severity: z.enum(['info', 'warning', 'error']),
    outcome: z.enum(['passed', 'failed', 'insufficient_evidence', 'candidate']),
    affectedFields: z.array(z.string()),
    expected: z.string().nullable(),
    observed: z.string().nullable(),
    difference: z.string().nullable(),
    tolerance: z.string().nullable(),
    evidence: z.array(z.string()).max(100000),
    reviewRequired: z.boolean(),
    reason: z.string(),
    candidateInvoiceId: z.uuid().nullable(),
    candidateVersionId: z.uuid().nullable(),
    candidateType: z.enum(['exact_candidate', 'fuzzy_candidate']).nullable(),
  })
  .strict();
export type FinancialFact = z.infer<typeof financialFactSchema>;
export type FinancialNumber = z.infer<typeof financialNumberSchema>;
export type FinancialInvoice = z.infer<typeof financialInvoiceSchema>;
export type FinancialLine = z.infer<typeof financialLineSchema>;
export type FinancialPolicy = z.infer<typeof financialPolicySchema>;
export type FinancialFinding = z.infer<typeof financialFindingSchema>;
