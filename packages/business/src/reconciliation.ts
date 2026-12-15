import { Decimal } from 'decimal.js';
import { decimalStringSchema } from '@docintel/contracts';

export interface AmountRecord {
  amount: string | null;
  currency: string | null;
}
export function reconcileAmounts(left: AmountRecord, right: AmountRecord, tolerance: string) {
  decimalStringSchema.parse(tolerance);
  if (new Decimal(tolerance).isNegative()) throw new Error('Tolerance cannot be negative');
  if (left.amount === null || right.amount === null || !left.currency || !right.currency)
    return { status: 'not_evaluable' as const, delta: null };
  if (left.currency !== right.currency)
    return { status: 'currency_mismatch' as const, delta: null };
  decimalStringSchema.parse(left.amount);
  decimalStringSchema.parse(right.amount);
  const Money = Decimal.clone({ precision: 60 });
  const delta = new Money(right.amount).minus(left.amount);
  return {
    status: delta.abs().lte(tolerance) ? ('matched' as const) : ('amount_mismatch' as const),
    delta: delta.toFixed(),
  };
}
