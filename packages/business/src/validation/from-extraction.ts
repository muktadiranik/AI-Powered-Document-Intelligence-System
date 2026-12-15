import type { FinancialFact, FinancialNumber, FinancialInvoice } from '@docintel/contracts';
import type { Prisma } from '../adapters/database.js';
export type ValidationSource = Prisma.ExtractionVersionGetPayload<{
  include: { lineItem_extractionVersion: true; fieldEvidence_extractionVersion: true };
}>;
export const unknownFact = (): FinancialFact => ({ value: null, raw: null, evidence: [] });
export const unknownNumber = (): FinancialNumber => ({ ...unknownFact(), currency: null });
export function financialInputFromExtraction(source: ValidationSource): FinancialInvoice {
  const fields = source.fields as {
    extracted?: Record<string, { raw?: string | null; normalized?: string | null }>;
  };
  const fact = (
    path: string,
    field: { raw?: string | null; normalized?: string | null } | undefined,
  ): FinancialFact => ({
    value: field?.normalized ?? null,
    raw: field?.raw ?? null,
    evidence: source.fieldEvidence_extractionVersion
      .filter((e) => e.fieldPath === path)
      .map((e) => e.id)
      .sort(),
  });
  const header = (key: string) => fact(key, fields.extracted?.[key]);
  const number = (f: FinancialFact): FinancialNumber => ({ ...f, currency: null });
  const supplier = source.supplier as { identityKey?: string } | null;
  return {
    schemaVersion: 'financial-input-1.0',
    organizationId: source.organizationId,
    invoiceId: source.invoiceId,
    versionId: source.id,
    invoiceNumber: header('invoiceNumber'),
    invoiceDate: header('invoiceDate'),
    supplierName: header('supplierName'),
    customerName: header('customerName'),
    supplierIdentity: supplier?.identityKey
      ? {
          value: supplier.identityKey,
          raw: header('supplierName').raw,
          evidence: header('supplierName').evidence,
        }
      : unknownFact(),
    currency: header('currency'),
    subtotal: number(header('subtotal')),
    tax: number(header('tax')),
    total: number(header('total')),
    discount: unknownNumber(),
    discountRate: unknownNumber(),
    charges: unknownNumber(),
    rounding: unknownNumber(),
    taxRate: unknownNumber(),
    lines: [...source.lineItem_extractionVersion]
      .sort((a, b) => a.ordinal - b.ordinal)
      .map((line, index) => {
        const values = (line.fields as typeof fields).extracted;
        const n = (key: string) => number(fact(`lineItems.${index}.${key}`, values?.[key]));
        return {
          id: line.id,
          quantity: n('quantity'),
          unitPrice: n('unitPrice'),
          amount: n('lineAmount'),
          discount: n('discount'),
          tax: n('tax'),
          discountRate: unknownNumber(),
          taxRate: unknownNumber(),
          priceBasis: unknownFact(),
          quantityPriceBasis: unknownFact(),
          amountBasis: unknownFact(),
          discountKind: unknownFact(),
          discountBasis: unknownFact(),
          taxBasis: unknownFact(),
        };
      }),
    // LLM extraction does not establish conventions or completeness. Review supplies evidence.
    conventions: {
      documentKind: unknownFact(),
      signConvention: unknownFact(),
      taxMode: unknownFact(),
      subtotalBasis: unknownFact(),
      subtotalScope: unknownFact(),
      linesComplete: unknownFact(),
      adjustmentsComplete: unknownFact(),
      discountKind: unknownFact(),
      discountBasis: unknownFact(),
      chargesKind: unknownFact(),
      roundingKind: unknownFact(),
      taxBasis: unknownFact(),
      roundingStage: unknownFact(),
    },
  };
}
