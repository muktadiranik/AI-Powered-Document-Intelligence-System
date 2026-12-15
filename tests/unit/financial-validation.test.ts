import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { financialFindingSchema, financialPolicySchema } from '@docintel/contracts';
import {
  validateFinancialInvoice,
  defaultFinancialPolicy,
  detectInvoiceDuplicates,
} from '@docintel/business';
import { financialFixture, fact, amount } from '../support/financial-fixture.js';
import type { FinancialInvoice } from '@docintel/contracts';
const rule = (input: FinancialInvoice, code: string, policy = defaultFinancialPolicy) =>
  validateFinancialInvoice(input, policy).filter((f) => f.ruleCode === code);
describe('deterministic financial rules', () => {
  it.each(['toString', 'constructor', '__proto__', '$', 'ZZZ'])(
    'withholds unsupported currency %s safely',
    (value) => {
      const input = financialFixture();
      input.currency = fact(value);
      expect(rule(input, 'FIN.CURRENCY')[0]?.outcome).toBe('insufficient_evidence');
    },
  );
  it('does not multiply quantities priced in unsupported packs or units', () => {
    const input = financialFixture();
    input.lines[0]!.quantityPriceBasis = fact('per_100_units');
    expect(rule(input, 'FIN.LINE_EXTENSION')[0]?.outcome).toBe('insufficient_evidence');
    expect(rule(input, 'FIN.UNSUPPORTED_CONVENTION')[0]?.affectedFields).toContain(
      'lines.0.quantityPriceBasis',
    );
  });
  it('supports mixed line rates through an evidenced per-line tax sum', () => {
    const input = financialFixture();
    input.conventions.roundingStage = fact('per_line');
    input.conventions.taxBasis = fact('sum_line_taxes');
    input.lines.push({
      ...structuredClone(input.lines[0]!),
      id: randomUUID(),
      taxRate: amount('0'),
      tax: amount('0'),
    });
    input.subtotal = amount('200');
    input.total = amount('220');
    expect(rule(input, 'FIN.DOCUMENT_TAX')[0]).toMatchObject({ expected: '20', outcome: 'passed' });
    input.conventions.linesComplete = fact(null);
    expect(rule(input, 'FIN.DOCUMENT_TAX')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('distinguishes combined rounding from independently rounded net/tax components', () => {
    const input = financialFixture();
    input.conventions.roundingStage = fact('per_line');
    input.lines[0]!.quantity = amount('1');
    input.lines[0]!.unitPrice = amount('0.045');
    input.lines[0]!.amountBasis = fact('gross');
    input.lines[0]!.amount = amount('0.06');
    const policy = { ...defaultFinancialPolicy, roundingMode: 'half_up' as const };
    expect(rule(input, 'FIN.LINE_EXTENSION', policy)[0]?.expected).toBe('0.05');
    expect(
      rule(input, 'FIN.LINE_EXTENSION', { ...policy, lineTotalRounding: 'components' })[0],
    ).toMatchObject({ expected: '0.06', outcome: 'passed' });
  });
  it('applies tax-base rounding policy explicitly', () => {
    const input = financialFixture();
    input.conventions.roundingStage = fact('per_line');
    input.lines[0]!.quantity = amount('1');
    input.lines[0]!.unitPrice = amount('0.045');
    input.lines[0]!.taxRate = amount('10');
    input.lines[0]!.tax = amount('0.01');
    const policy = { ...defaultFinancialPolicy, roundingMode: 'half_up' as const };
    expect(rule(input, 'FIN.LINE_TAX', policy)[0]?.expected).toBe('0');
    expect(
      rule(input, 'FIN.LINE_TAX', { ...policy, taxBaseRounding: 'currency' })[0],
    ).toMatchObject({ expected: '0.01', outcome: 'passed' });
  });
  it('rounds signed negative half ties without binary floating point', () => {
    const input = financialFixture();
    input.conventions.roundingStage = fact('per_line');
    input.lines[0]!.quantity = amount('-1');
    input.lines[0]!.unitPrice = amount('1.005');
    input.lines[0]!.amount = amount('-1.01');
    expect(
      rule(input, 'FIN.LINE_EXTENSION', { ...defaultFinancialPolicy, roundingMode: 'half_up' })[0],
    ).toMatchObject({ outcome: 'passed', expected: '-1.01' });
  });
  it('validates an exclusive invoice and leaves observations unchanged', () => {
    const input = financialFixture(),
      original = structuredClone(input);
    const results = validateFinancialInvoice(input);
    expect(results.some((f) => f.outcome === 'failed')).toBe(false);
    for (const code of [
      'FIN.LINE_EXTENSION',
      'FIN.LINE_TAX',
      'FIN.LINE_SUM',
      'FIN.DOCUMENT_TAX',
      'FIN.TOTAL',
    ])
      expect(results.find((f) => f.ruleCode === code)?.outcome).toBe('passed');
    expect(input).toEqual(original);
    for (const f of results) expect(financialFindingSchema.safeParse(f).success).toBe(true);
    expect(rule(input, 'FIN.TOTAL')[0]).toMatchObject({
      expected: '120',
      observed: '120',
      difference: '0',
      tolerance: '0',
      reviewRequired: false,
      ruleVersion: 'financial-rules-1.0',
    });
  });
  it('does not add tax twice on an inclusive invoice', () => {
    const input = financialFixture();
    input.conventions.taxMode = fact('inclusive');
    input.conventions.subtotalBasis = fact('gross');
    input.lines[0]!.priceBasis = fact('gross');
    input.lines[0]!.amountBasis = fact('gross');
    input.lines[0]!.unitPrice = amount('60');
    input.lines[0]!.amount = amount('120');
    input.subtotal = amount('120');
    for (const code of [
      'FIN.LINE_EXTENSION',
      'FIN.LINE_TAX',
      'FIN.LINE_SUM',
      'FIN.DOCUMENT_TAX',
      'FIN.TOTAL',
    ])
      expect(rule(input, code)[0]?.outcome).toBe('passed');
    input.total = amount('140');
    expect(rule(input, 'FIN.TOTAL')[0]).toMatchObject({
      outcome: 'failed',
      expected: '120',
      difference: '20',
      reviewRequired: true,
    });
  });
  it('converts evidenced inclusive gross prices to net line amounts', () => {
    const input = financialFixture();
    input.conventions.taxMode = fact('inclusive');
    input.lines[0]!.priceBasis = fact('gross');
    input.lines[0]!.unitPrice = amount('60');
    expect(rule(input, 'FIN.LINE_EXTENSION')[0]).toMatchObject({
      outcome: 'passed',
      expected: '100',
    });
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('supports explicitly evidenced zero-tax transactions', () => {
    const input = financialFixture();
    input.taxRate = amount('0');
    input.tax = amount('0');
    input.total = amount('100');
    input.lines[0]!.taxRate = amount('0');
    input.lines[0]!.tax = amount('0');
    expect(rule(input, 'FIN.DOCUMENT_TAX')[0]?.outcome).toBe('passed');
    expect(rule(input, 'FIN.LINE_TAX')[0]?.outcome).toBe('passed');
    input.taxRate = amount(null);
    expect(rule(input, 'FIN.DOCUMENT_TAX')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('supports signed credit notes without changing amount signs', () => {
    const input = financialFixture();
    input.conventions.documentKind = fact('credit_note');
    input.lines[0]!.quantity = amount('-2');
    input.lines[0]!.amount = amount('-100');
    input.lines[0]!.tax = amount('-20');
    input.subtotal = amount('-100');
    input.tax = amount('-20');
    input.total = amount('-120');
    expect(validateFinancialInvoice(input).some((f) => f.outcome === 'failed')).toBe(false);
    expect(rule(input, 'FIN.TOTAL')[0]?.expected).toBe('-120');
    input.conventions.signConvention = fact('unsigned_credit');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('rejects a positive credit total under an explicitly signed credit convention', () => {
    const input = financialFixture();
    input.conventions.documentKind = fact('credit_note');
    expect(rule(input, 'FIN.CREDIT_SIGN')[0]?.outcome).toBe('failed');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('validates line percentage discounts on the known extension base', () => {
    const input = financialFixture(),
      line = input.lines[0]!;
    line.discountKind = fact('percent');
    line.discount = amount('10');
    line.discountRate = amount('10');
    line.amount = amount('90');
    line.tax = amount('18');
    input.subtotal = amount('90');
    input.tax = amount('18');
    input.total = amount('108');
    expect(rule(input, 'FIN.LINE_DISCOUNT')[0]?.outcome).toBe('passed');
    expect(rule(input, 'FIN.LINE_EXTENSION')[0]?.expected).toBe('90');
    line.discountBasis = fact(null);
    expect(rule(input, 'FIN.LINE_DISCOUNT')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('accounts for document discount, shipping charges, tax and a rounding adjustment', () => {
    const input = financialFixture();
    input.conventions.discountKind = fact('percent');
    input.discount = amount('10');
    input.discountRate = amount('10');
    input.conventions.chargesKind = fact('amount');
    input.charges = amount('5');
    input.conventions.roundingKind = fact('amount');
    input.rounding = amount('0.01');
    input.tax = amount('19');
    input.total = amount('114.01');
    expect(rule(input, 'FIN.DOCUMENT_DISCOUNT')[0]?.outcome).toBe('passed');
    expect(rule(input, 'FIN.DOCUMENT_TAX')[0]?.expected).toBe('19');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('passed');
    input.charges = amount(null);
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('applies signed credit discounts and negative charges explicitly', () => {
    const input = financialFixture();
    input.conventions.documentKind = fact('credit_note');
    input.lines[0]!.quantity = amount('-2');
    input.lines[0]!.discountKind = fact('amount');
    input.lines[0]!.discount = amount('-10');
    input.lines[0]!.amount = amount('-90');
    input.lines[0]!.tax = amount('-18');
    input.subtotal = amount('-90');
    input.conventions.discountKind = fact('amount');
    input.discount = amount('-5');
    input.conventions.chargesKind = fact('amount');
    input.charges = amount('-2');
    input.tax = amount('-17.4');
    input.total = amount('-104.4');
    expect(rule(input, 'FIN.LINE_EXTENSION')[0]?.expected).toBe('-90');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('passed');
  });
  it.each([
    ['half_even', '1'],
    ['half_up', '1.01'],
    ['down', '1'],
    ['up', '1.01'],
  ] as const)('uses explicit %s rounding', (roundingMode, expected) => {
    const input = financialFixture();
    input.conventions.roundingStage = fact('per_line');
    input.lines[0]!.quantity = amount('1');
    input.lines[0]!.unitPrice = amount('1.005');
    input.lines[0]!.amount = amount(expected);
    expect(
      rule(input, 'FIN.LINE_EXTENSION', { ...defaultFinancialPolicy, roundingMode })[0],
    ).toMatchObject({ outcome: 'passed', expected });
  });
  it.each([
    ['JPY', '1.5', '2'],
    ['KWD', '1.2345', '1.234'],
    ['CLF', '1.23456', '1.2346'],
  ] as const)('uses configured precision for %s', (currency, price, expected) => {
    const input = financialFixture();
    input.currency = fact(currency);
    input.conventions.roundingStage = fact('per_line');
    input.lines[0]!.quantity = amount('1');
    input.lines[0]!.unitPrice = amount(price);
    input.lines[0]!.amount = amount(expected);
    expect(rule(input, 'FIN.LINE_EXTENSION')[0]).toMatchObject({ outcome: 'passed', expected });
  });
  it('distinguishes per-line and aggregate rounding and final tolerance', () => {
    const input = financialFixture();
    input.lines[0]!.amount = amount('0.005');
    input.lines.push({ ...structuredClone(input.lines[0]!), id: randomUUID() });
    input.subtotal = amount('0.01');
    expect(rule(input, 'FIN.LINE_SUM')[0]?.outcome).toBe('passed');
    input.conventions.roundingStage = fact('per_line');
    expect(rule(input, 'FIN.LINE_SUM')[0]).toMatchObject({ outcome: 'failed', expected: '0' });
    input.total = amount('120.01');
    input.subtotal = amount('100');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('failed');
    expect(
      rule(input, 'FIN.TOTAL', {
        ...defaultFinancialPolicy,
        tolerances: { 'FIN.TOTAL': '0.01' },
      })[0]?.outcome,
    ).toBe('passed');
  });
  it('does not assume absent adjustments, completeness, bases or currencies', () => {
    const input = financialFixture();
    input.conventions.chargesKind = fact(null);
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
    input.conventions.linesComplete = fact(null);
    expect(rule(input, 'FIN.LINE_SUM')[0]?.outcome).toBe('insufficient_evidence');
    input.lines[0]!.quantity.evidence = [];
    expect(rule(input, 'FIN.LINE_EXTENSION')[0]?.outcome).toBe('insufficient_evidence');
    input.currency = fact('$');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
  });
  it('flags cross-currency and unsupported mixed/compound conventions', () => {
    const input = financialFixture();
    input.lines[0]!.unitPrice.currency = fact('EUR');
    expect(rule(input, 'FIN.CURRENCY_CONSISTENCY')[0]?.outcome).toBe('failed');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
    input.lines[0]!.unitPrice.currency = null;
    input.conventions.taxMode = fact('compound');
    expect(rule(input, 'FIN.CONVENTIONS')[0]?.outcome).toBe('insufficient_evidence');
  });
  it.each(['NaN', 'Infinity', '1e3', '1,234.56', '12oops', '0.1234567890123'])(
    'flags invalid numeric %s without coercion',
    (value) => {
      const input = financialFixture();
      input.total = amount(value);
      expect(rule(input, 'FIN.NUMERIC').find((f) => f.affectedFields[0] === 'total')?.outcome).toBe(
        'failed',
      );
      expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
    },
  );
  it.each(['2025-02-29', '2026-02-30', '13/12/2026', '0000-01-01'])(
    'flags invalid/ambiguous date %s',
    (value) => {
      const input = financialFixture();
      input.invoiceDate = fact(value);
      expect(rule(input, 'FIN.DATE')[0]?.outcome).toBe('failed');
    },
  );
  it('reports missing fields and conflicting none/amount adjustments without repairing them', () => {
    const input = financialFixture();
    input.invoiceNumber = fact(null);
    input.discount = amount('10');
    expect(
      rule(input, 'FIN.REQUIRED').find((f) => f.affectedFields[0] === 'invoiceNumber')?.outcome,
    ).toBe('insufficient_evidence');
    expect(rule(input, 'FIN.ADJUSTMENT_CONTRADICTION')[0]?.outcome).toBe('failed');
    expect(rule(input, 'FIN.TOTAL')[0]?.outcome).toBe('insufficient_evidence');
    expect(input.discount.value).toBe('10');
    expect(
      financialPolicySchema.safeParse({ ...defaultFinancialPolicy, defaultTolerance: '-1' })
        .success,
    ).toBe(false);
  });
});
describe('invoice duplicates are scoped candidates, independent of file identity', () => {
  const pair = () => {
    const a = financialFixture(),
      b = structuredClone(a);
    b.invoiceId = randomUUID();
    b.versionId = randomUUID();
    return { a, b };
  };
  it('finds exact identity/number/date/currency/amount candidates and requires review', () => {
    const { a, b } = pair();
    expect(detectInvoiceDuplicates(a, [b])[0]).toMatchObject({
      ruleCode: 'DUP.EXACT_CANDIDATE',
      candidateType: 'exact_candidate',
      reviewRequired: true,
      outcome: 'candidate',
    });
  });
  it('preserves leading-zero identifiers and distinguishes fuzzy OCR variants', () => {
    const { a, b } = pair();
    b.invoiceNumber = fact('INV-01');
    expect(detectInvoiceDuplicates(a, [b])[0]?.candidateType).toBe('fuzzy_candidate');
  });
  it('keeps conflicting supporting amounts as a weaker candidate', () => {
    const { a, b } = pair();
    b.total = amount('999');
    expect(detectInvoiceDuplicates(a, [b])[0]?.candidateType).toBe('fuzzy_candidate');
  });
  it('treats supplier names as weak identity and blocks conflicting resolved identities', () => {
    const { a, b } = pair();
    a.supplierIdentity = fact(null);
    expect(
      detectInvoiceDuplicates(a, [b]).find((f) => f.outcome === 'candidate')?.candidateType,
    ).toBe('fuzzy_candidate');
    a.supplierIdentity = fact('vendor:other');
    expect(detectInvoiceDuplicates(a, [b]).filter((f) => f.outcome === 'candidate')).toEqual([]);
  });
  it('handles missing invoice numbers explicitly without claiming exact duplicates', () => {
    const { a, b } = pair();
    a.invoiceNumber = fact(null);
    const findings = detectInvoiceDuplicates(a, [b]);
    expect(findings.map((f) => f.ruleCode)).toContain('DUP.MISSING_NUMBER');
    expect(findings.find((f) => f.outcome === 'candidate')?.ruleCode).toBe(
      'DUP.MISSING_NUMBER_CANDIDATE',
    );
  });
  it('ignores another organization and all revisions of the same invoice', () => {
    const { a, b } = pair();
    b.organizationId = randomUUID();
    expect(detectInvoiceDuplicates(a, [b])).toEqual([]);
    b.organizationId = a.organizationId;
    b.invoiceId = a.invoiceId;
    expect(detectInvoiceDuplicates(a, [b])).toEqual([]);
  });
  it('requires supporting evidence for missing-number/name matches and never uses a hash', () => {
    const { a, b } = pair();
    a.invoiceNumber = fact(null);
    a.total.evidence = [];
    expect(detectInvoiceDuplicates(a, [b]).some((f) => f.outcome === 'candidate')).toBe(false);
    expect(Object.keys(a)).not.toContain('sha256');
  });
});
