import { expect, it } from 'vitest';
import { reconcileAmounts } from '@docintel/business';

it('never compares missing values as zero or converts unknown currencies', () => {
  expect(
    reconcileAmounts({ amount: null, currency: 'USD' }, { amount: '0', currency: 'USD' }, '0.01')
      .status,
  ).toBe('not_evaluable');
  expect(
    reconcileAmounts({ amount: '1', currency: 'USD' }, { amount: '1', currency: 'EUR' }, '0.01')
      .status,
  ).toBe('currency_mismatch');
});
it('compares signed financial values with exact decimals', () => {
  expect(
    reconcileAmounts(
      { amount: '-0.1', currency: 'USD' },
      { amount: '-0.12', currency: 'USD' },
      '0.01',
    ),
  ).toEqual({ status: 'amount_mismatch', delta: '-0.02' });
});
