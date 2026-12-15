import { randomUUID } from 'node:crypto';
import type { FinancialFact, FinancialNumber, FinancialInvoice } from '@docintel/contracts';
export const fact = (value: string | null, evidence = ['fixture-evidence']): FinancialFact => ({
  value,
  raw: value,
  evidence: value === null ? [] : evidence,
});
export const amount = (value: string | null, evidence = ['fixture-evidence']): FinancialNumber => ({
  ...fact(value, evidence),
  currency: null,
});
export function financialFixture(): FinancialInvoice {
  return {
    schemaVersion: 'financial-input-1.0',
    organizationId: randomUUID(),
    invoiceId: randomUUID(),
    versionId: randomUUID(),
    invoiceNumber: fact('INV-001'),
    invoiceDate: fact('2026-12-13'),
    supplierName: fact('Acme Supplies'),
    supplierIdentity: fact('vendor:acme'),
    customerName: fact('Customer'),
    currency: fact('USD'),
    subtotal: amount('100'),
    tax: amount('20'),
    total: amount('120'),
    discount: amount(null),
    discountRate: amount(null),
    charges: amount(null),
    rounding: amount(null),
    taxRate: amount('20'),
    lines: [
      {
        id: randomUUID(),
        quantity: amount('2'),
        unitPrice: amount('50'),
        amount: amount('100'),
        discount: amount(null),
        discountRate: amount(null),
        tax: amount('20'),
        taxRate: amount('20'),
        priceBasis: fact('net'),
        quantityPriceBasis: fact('per_quantity_unit'),
        amountBasis: fact('net'),
        discountKind: fact('none'),
        discountBasis: fact('extended_price'),
        taxBasis: fact('after_discount'),
      },
    ],
    conventions: {
      documentKind: fact('invoice'),
      signConvention: fact('signed'),
      taxMode: fact('exclusive'),
      subtotalBasis: fact('net'),
      subtotalScope: fact('after_line_discounts_before_document_adjustments'),
      linesComplete: fact('true'),
      adjustmentsComplete: fact('true'),
      discountKind: fact('none'),
      discountBasis: fact('subtotal'),
      chargesKind: fact('none'),
      roundingKind: fact('none'),
      taxBasis: fact('adjusted_subtotal'),
      roundingStage: fact('aggregate'),
    },
  };
}
