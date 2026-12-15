import { financialPolicySchema } from '@docintel/contracts';
import type { FinancialPolicy } from '@docintel/contracts';

/** Explicit supported subset. Unknown currencies require an operator policy, never a 2dp fallback. */
export const defaultFinancialPolicy: FinancialPolicy = financialPolicySchema.parse({
  version: 'financial-policy-1.0',
  currencyPrecision: { USD: 2, EUR: 2, GBP: 2, BDT: 2, JPY: 0, KWD: 3, BHD: 3, CLF: 4 },
  roundingMode: 'half_even',
  taxBaseRounding: 'unrounded',
  lineTotalRounding: 'combined',
  defaultTolerance: '0',
  tolerances: {},
  requiredFields: ['invoiceNumber', 'invoiceDate', 'supplierName', 'currency', 'total'],
  duplicateDateDays: 3,
  duplicateNameThreshold: 0.9,
});
