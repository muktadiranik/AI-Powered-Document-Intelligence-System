import { Decimal } from 'decimal.js';
import { Prisma } from './adapters/database.js';
import { decimalStringSchema } from '@docintel/contracts';

/** Legacy exclusive-component diagnostic only. Invoice assessment uses validateFinancialInvoice. */
export function validateTotal(subtotal: string, tax: string, total: string, tolerance: string) {
  [subtotal, tax, total, tolerance].forEach((value) => decimalStringSchema.parse(value));
  const Money = Decimal.clone({ precision: 60 });
  const permitted = new Money(tolerance);
  if (permitted.isNegative()) throw new Error('Tolerance cannot be negative');
  const expected = new Money(subtotal).plus(tax);
  const delta = new Money(total).minus(expected);
  return {
    expected: expected.toFixed(),
    observed: new Money(total).toFixed(),
    delta: delta.toFixed(),
    tolerance: permitted.toFixed(),
    outcome: delta.abs().lte(permitted) ? 'pass' : 'fail',
  };
}
export function serializeForApi(value: unknown): unknown {
  if (Prisma.Decimal.isDecimal(value) || Decimal.isDecimal(value)) return value.toFixed();
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serializeForApi);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, serializeForApi(child)]),
    );
  return value;
}
