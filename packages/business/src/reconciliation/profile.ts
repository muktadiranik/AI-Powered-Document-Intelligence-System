import { comparisonFields } from '@docintel/contracts';
import type { ComparisonProfile } from '@docintel/contracts';
export const defaultComparisonProfile: ComparisonProfile = {
  schemaVersion: 'comparison-profile-1.0',
  name: 'Exact financial comparison',
  version: 1,
  normalization: {
    version: 'normalization-1.0',
    nfkc: true,
    trim: true,
    collapseWhitespace: true,
    caseFold: 'upper',
    identifierSeparators: 'preserve',
  },
  businessKey: ['invoiceNumber', 'supplier'],
  fields: comparisonFields
    .filter((field) => field !== 'supplierIdentity')
    .map((field) => ({ field, required: true, tolerance: '0' })),
  dateToleranceDays: 0,
  fuzzy: { enabled: true, nameThreshold: 0.85, maxProposals: 10000 },
  aggregation: null,
  lineItems: {
    enabled: true,
    fallback: 'none',
    aggregation: 'none',
    fields: [
      { field: 'quantity', required: true, tolerance: '0' },
      { field: 'unitPrice', required: true, tolerance: '0' },
      { field: 'amount', required: true, tolerance: '0' },
    ],
  },
  exchangeRates: [],
  rounding: {
    mode: 'half_even',
    currencyPrecision: { USD: 2, EUR: 2, GBP: 2, BDT: 2, JPY: 0, KWD: 3 },
  },
  maxRecordsPerSide: 1000,
};
