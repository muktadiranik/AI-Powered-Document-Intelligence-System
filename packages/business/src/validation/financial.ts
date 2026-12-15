import { Decimal } from 'decimal.js';
import {
  decimalStringSchema,
  financialInvoiceSchema,
  financialPolicySchema,
} from '@docintel/contracts';
import type {
  FinancialFact,
  FinancialNumber,
  FinancialPolicy,
  FinancialFinding,
} from '@docintel/contracts';
import { defaultFinancialPolicy } from './policy.js';
const D = Decimal.clone({ precision: 100, rounding: Decimal.ROUND_HALF_EVEN });
const rounding = {
  half_up: Decimal.ROUND_HALF_UP,
  half_even: Decimal.ROUND_HALF_EVEN,
  down: Decimal.ROUND_DOWN,
  up: Decimal.ROUND_UP,
  floor: Decimal.ROUND_FLOOR,
  ceil: Decimal.ROUND_CEIL,
};
export const hasFact = (fact: FinancialFact) =>
  fact.value !== null && fact.value.trim() !== '' && fact.evidence.length > 0;
export const validFinancialDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value &&
  value.slice(0, 4) !== '0000';
export function finding(
  policy: FinancialPolicy,
  ruleCode: string,
  affectedFields: string[],
  outcome: FinancialFinding['outcome'],
  reason: string,
  evidence: string[] = [],
): FinancialFinding {
  return {
    ruleCode,
    ruleVersion: 'financial-rules-1.0',
    policyVersion: policy.version,
    severity: outcome === 'failed' ? 'error' : outcome === 'passed' ? 'info' : 'warning',
    outcome,
    affectedFields,
    expected: null,
    observed: null,
    difference: null,
    tolerance: null,
    evidence: [...new Set(evidence)],
    reviewRequired: outcome !== 'passed',
    reason,
    candidateInvoiceId: null,
    candidateVersionId: null,
    candidateType: null,
  };
}
/** Pure deterministic evaluation. It never changes observations or supplies missing values. */
export function validateFinancialInvoice(
  value: unknown,
  configuration: FinancialPolicy = defaultFinancialPolicy,
): FinancialFinding[] {
  const invoice = financialInvoiceSchema.parse(value),
    policy = financialPolicySchema.parse(configuration);
  const results: FinancialFinding[] = [];
  const c = invoice.conventions;
  const code = invoice.currency.value;
  const precision =
    hasFact(invoice.currency) &&
    code &&
    /^[A-Z]{3}$/.test(code) &&
    Object.hasOwn(policy.currencyPrecision, code)
      ? policy.currencyPrecision[code]
      : undefined;
  let moneyValid = precision !== undefined;
  const emit = (
    rule: string,
    paths: string[],
    outcome: FinancialFinding['outcome'],
    reason: string,
    facts: FinancialFact[] = [],
  ) => {
    const item = finding(
      policy,
      rule,
      paths,
      outcome,
      reason,
      facts.flatMap((f) => f.evidence),
    );
    results.push(item);
    return item;
  };
  const known = (fact: FinancialFact, allowed: string[]) =>
    hasFact(fact) && allowed.includes(fact.value!);
  const supported = (path: string, fact: FinancialFact, allowed: string[]) => {
    if (hasFact(fact) && !allowed.includes(fact.value!)) {
      const f = emit(
        'FIN.UNSUPPORTED_CONVENTION',
        [path],
        'insufficient_evidence',
        'This evidenced convention is outside the supported deterministic rule set',
        [fact],
      );
      f.observed = fact.value;
    }
  };
  const conventions: Record<keyof typeof c, string[]> = {
    documentKind: ['invoice', 'receipt', 'credit_note'],
    signConvention: ['signed'],
    taxMode: ['exclusive', 'inclusive'],
    subtotalBasis: ['net', 'gross'],
    subtotalScope: ['after_line_discounts_before_document_adjustments'],
    linesComplete: ['true', 'false'],
    adjustmentsComplete: ['true', 'false'],
    discountKind: ['none', 'amount', 'percent'],
    discountBasis: ['subtotal'],
    chargesKind: ['none', 'amount'],
    roundingKind: ['none', 'amount'],
    taxBasis: ['adjusted_subtotal', 'sum_line_taxes'],
    roundingStage: ['per_line', 'aggregate'],
  };
  for (const key of Object.keys(conventions) as (keyof typeof c)[])
    supported(`conventions.${key}`, c[key], conventions[key]);
  const numeric = (fact: FinancialNumber) =>
    hasFact(fact) && decimalStringSchema.safeParse(fact.value).success ? new D(fact.value!) : null;
  const round = (n: Decimal) => n.toDecimalPlaces(precision!, rounding[policy.roundingMode]);
  const compare = (
    rule: string,
    paths: string[],
    expected: Decimal | null,
    observed: FinancialNumber,
    facts: FinancialFact[],
    reason: string,
    quantize = true,
  ) => {
    const actual = numeric(observed);
    if (!moneyValid || expected === null || actual === null) {
      emit(rule, paths, 'insufficient_evidence', reason, [...facts, observed]);
      return;
    }
    const rounded = quantize ? round(expected) : expected,
      tolerance = new D(policy.tolerances[rule] ?? policy.defaultTolerance);
    const delta = actual.minus(rounded);
    const item = emit(
      rule,
      paths,
      delta.abs().lte(tolerance) ? 'passed' : 'failed',
      `Compared using ${policy.roundingMode} at ${precision} decimal places`,
      [...facts, observed, invoice.currency],
    );
    item.expected = rounded.toFixed();
    item.observed = actual.toFixed();
    item.difference = delta.toFixed();
    item.tolerance = tolerance.toFixed();
  };
  for (const key of policy.requiredFields) {
    const fact = invoice[key];
    emit(
      'FIN.REQUIRED',
      [key],
      hasFact(fact) ? 'passed' : 'insufficient_evidence',
      hasFact(fact)
        ? 'Required observation has evidence'
        : 'Required field is missing, ambiguous or lacks evidence',
      [fact],
    );
  }
  emit(
    'FIN.DATE',
    ['invoiceDate'],
    !hasFact(invoice.invoiceDate)
      ? 'insufficient_evidence'
      : validFinancialDate(invoice.invoiceDate.value!)
        ? 'passed'
        : 'failed',
    'Date must be a real unambiguous ISO calendar date',
    [invoice.invoiceDate],
  );
  emit(
    'FIN.CURRENCY',
    ['currency'],
    !hasFact(invoice.currency)
      ? 'insufficient_evidence'
      : precision === undefined
        ? 'insufficient_evidence'
        : 'passed',
    precision === undefined
      ? 'Currency is missing, ambiguous or outside the configured precision policy'
      : 'Explicit currency precision policy found',
    [invoice.currency],
  );
  const numbers: [string, FinancialNumber, boolean][] = [
    ...(['subtotal', 'tax', 'total', 'discount', 'charges', 'rounding'] as const).map(
      (k) => [k, invoice[k], true] as [string, FinancialNumber, boolean],
    ),
    ['discountRate', invoice.discountRate, false],
    ['taxRate', invoice.taxRate, false],
    ...invoice.lines.flatMap((line, index) =>
      (
        ['quantity', 'unitPrice', 'amount', 'discount', 'discountRate', 'tax', 'taxRate'] as const
      ).map(
        (k) =>
          [
            `lines.${index}.${k}`,
            line[k],
            !['quantity', 'discountRate', 'taxRate'].includes(k),
          ] as [string, FinancialNumber, boolean],
      ),
    ),
  ];
  for (const [path, fact, monetary] of numbers) {
    if (fact.value === null) continue;
    const parsed = decimalStringSchema.safeParse(fact.value);
    emit(
      'FIN.NUMERIC',
      [path],
      parsed.success ? (hasFact(fact) ? 'passed' : 'insufficient_evidence') : 'failed',
      parsed.success
        ? 'Canonical decimal string; arithmetic still requires evidence'
        : 'Invalid numeric value; no coercion from locale strings, exponents, NaN or Infinity',
      [fact],
    );
    if (!parsed.success && monetary) moneyValid = false;
    if (
      path.endsWith('Rate') &&
      parsed.success &&
      (new D(fact.value).lt(0) || new D(fact.value).gt(100))
    )
      emit(
        'FIN.RATE_RANGE',
        [path],
        'failed',
        'Supported single percentage rates must be between 0 and 100',
        [fact],
      );
    if (monetary && fact.currency && hasFact(fact.currency)) {
      const match = fact.currency.value === code;
      emit(
        'FIN.CURRENCY_CONSISTENCY',
        [path, 'currency'],
        match && hasFact(invoice.currency)
          ? 'passed'
          : hasFact(invoice.currency)
            ? 'failed'
            : 'insufficient_evidence',
        'Explicit component currency must match document currency; no FX conversion',
        [fact.currency, invoice.currency],
      );
      if (!match) moneyValid = false;
    }
    if (
      monetary &&
      !path.endsWith('unitPrice') &&
      !(path.startsWith('lines.') && known(c.roundingStage, ['aggregate'])) &&
      parsed.success &&
      precision !== undefined &&
      new D(fact.value).decimalPlaces() > precision
    )
      emit(
        'FIN.PRECISION',
        [path],
        'failed',
        'Observed monetary amount exceeds configured currency precision; original is preserved',
        [fact, invoice.currency],
      );
  }
  const signSupported =
    known(c.signConvention, ['signed']) &&
    known(c.documentKind, ['invoice', 'receipt', 'credit_note']);
  const signOkay =
    c.documentKind.value !== 'credit_note' ||
    numeric(invoice.total) === null ||
    numeric(invoice.total)!.lte(0);
  emit(
    'FIN.CONVENTIONS',
    ['conventions'],
    signSupported && known(c.taxMode, ['exclusive', 'inclusive'])
      ? 'passed'
      : 'insufficient_evidence',
    'Supported arithmetic requires evidenced signed amounts and exclusive/inclusive treatment; mixed, compound, reverse-charge and unsigned-credit conventions need another policy',
    [c.signConvention, c.documentKind, c.taxMode],
  );
  if (signSupported && !signOkay)
    emit(
      'FIN.CREDIT_SIGN',
      ['total', 'conventions.signConvention'],
      'failed',
      'Signed credit-note total is positive; no sign repair is applied',
      [invoice.total, c.signConvention, c.documentKind],
    );
  const arithmetic = signSupported && signOkay && known(c.taxMode, ['exclusive', 'inclusive']);
  const rate = (fact: FinancialNumber) => {
    const n = numeric(fact);
    return n && n.gte(0) && n.lte(100) ? n.div(100) : null;
  };
  const component = (kind: FinancialFact, observed: FinancialNumber) => {
    if (known(kind, ['none']))
      return observed.value === null || numeric(observed)?.isZero() ? new D(0) : null;
    return known(kind, ['amount', 'percent']) ? numeric(observed) : null;
  };
  const noneCheck = (path: string, kind: FinancialFact, amount: FinancialNumber) => {
    if (known(kind, ['none']) && amount.value !== null && !numeric(amount)?.isZero())
      emit(
        'FIN.ADJUSTMENT_CONTRADICTION',
        [path],
        'failed',
        'A stated amount conflicts with an evidenced absence of this adjustment',
        [kind, amount],
      );
  };
  invoice.lines.forEach((line, index) => {
    const path = `lines.${index}`;
    supported(`${path}.priceBasis`, line.priceBasis, ['net', 'gross']);
    supported(`${path}.quantityPriceBasis`, line.quantityPriceBasis, ['per_quantity_unit']);
    supported(`${path}.amountBasis`, line.amountBasis, ['net', 'gross']);
    supported(`${path}.discountKind`, line.discountKind, ['none', 'amount', 'percent']);
    supported(`${path}.discountBasis`, line.discountBasis, ['extended_price']);
    supported(`${path}.taxBasis`, line.taxBasis, ['after_discount']);
    const q = numeric(line.quantity),
      p = numeric(line.unitPrice);
    const extended =
      q && p && known(line.quantityPriceBasis, ['per_quantity_unit']) ? q.mul(p) : null;
    const discount = component(line.discountKind, line.discount);
    noneCheck(`${path}.discount`, line.discountKind, line.discount);
    const baseKnown =
      known(line.discountKind, ['none']) || known(line.discountBasis, ['extended_price']);
    const after =
      extended !== null && discount !== null && baseKnown ? extended.minus(discount) : null;
    const lineMode = c.taxMode.value;
    const basis =
      known(line.priceBasis, [lineMode === 'inclusive' ? 'gross' : 'net']) &&
      known(line.amountBasis, ['net', 'gross']);
    const r = rate(line.taxRate);
    const taxKnown =
      arithmetic &&
      basis &&
      known(line.taxBasis, ['after_discount']) &&
      after !== null &&
      r !== null;
    const taxable = taxKnown
      ? policy.taxBaseRounding === 'currency' && moneyValid
        ? round(after!)
        : after!
      : null;
    const expectedTax =
      taxable !== null
        ? lineMode === 'inclusive'
          ? taxable.minus(taxable.div(new D(1).plus(r!)))
          : taxable.mul(r!)
        : null;
    let expectedAmount: Decimal | null = null;
    if (
      arithmetic &&
      basis &&
      after !== null &&
      known(c.roundingStage, ['per_line', 'aggregate'])
    ) {
      if (line.priceBasis.value === line.amountBasis.value) expectedAmount = after;
      else if (expectedTax !== null)
        expectedAmount =
          line.priceBasis.value === 'net'
            ? policy.lineTotalRounding === 'components' &&
              c.roundingStage.value === 'per_line' &&
              moneyValid
              ? round(after).plus(round(expectedTax))
              : after.plus(expectedTax)
            : policy.lineTotalRounding === 'components' &&
                c.roundingStage.value === 'per_line' &&
                moneyValid
              ? round(after).minus(round(expectedTax))
              : after.minus(expectedTax);
    }
    if (known(line.discountKind, ['percent']))
      compare(
        'FIN.LINE_DISCOUNT',
        [`${path}.discount`],
        arithmetic && baseKnown && extended !== null && rate(line.discountRate) !== null
          ? extended.mul(rate(line.discountRate)!)
          : null,
        line.discount,
        [line.quantity, line.unitPrice, line.discountKind, line.discountRate, line.discountBasis],
        'Percentage discount requires a known extended-price base and rate',
      );
    compare(
      'FIN.LINE_EXTENSION',
      [`${path}.quantity`, `${path}.unitPrice`, `${path}.amount`],
      expectedAmount,
      line.amount,
      [
        line.quantity,
        line.unitPrice,
        line.quantityPriceBasis,
        line.priceBasis,
        line.amountBasis,
        line.discountKind,
        line.discountBasis,
        line.discount,
        line.taxBasis,
        line.taxRate,
        c.taxMode,
        c.signConvention,
        c.documentKind,
        c.roundingStage,
      ],
      'Quantity × price needs known amount/price basis, signed conventions, discount treatment and rounding stage',
      c.roundingStage.value === 'per_line',
    );
    compare(
      'FIN.LINE_TAX',
      [`${path}.tax`],
      expectedTax,
      line.tax,
      [
        line.quantity,
        line.unitPrice,
        line.quantityPriceBasis,
        line.discount,
        line.discountKind,
        line.discountBasis,
        line.priceBasis,
        line.taxBasis,
        line.taxRate,
        c.taxMode,
        c.signConvention,
        c.documentKind,
        c.roundingStage,
      ],
      'Tax needs a supported single rate and evidenced after-discount base',
      c.roundingStage.value === 'per_line',
    );
  });
  const sumReady =
    moneyValid &&
    arithmetic &&
    known(c.linesComplete, ['true']) &&
    known(c.subtotalScope, ['after_line_discounts_before_document_adjustments']) &&
    known(c.subtotalBasis, ['net', 'gross']) &&
    known(c.roundingStage, ['per_line', 'aggregate']) &&
    invoice.lines.length > 0 &&
    invoice.lines.every(
      (line) => numeric(line.amount) !== null && known(line.amountBasis, [c.subtotalBasis.value!]),
    );
  const lineSum = sumReady
    ? invoice.lines.reduce(
        (sum, line) =>
          sum.plus(
            c.roundingStage.value === 'per_line'
              ? round(numeric(line.amount)!)
              : numeric(line.amount)!,
          ),
        new D(0),
      )
    : null;
  compare(
    'FIN.LINE_SUM',
    ['lines', 'subtotal'],
    lineSum,
    invoice.subtotal,
    [
      c.linesComplete,
      c.subtotalScope,
      c.subtotalBasis,
      c.roundingStage,
      ...invoice.lines.flatMap((line) => [line.amount, line.amountBasis]),
    ],
    'Subtotal comparison requires complete lines with a matching net/gross basis',
  );
  noneCheck('discount', c.discountKind, invoice.discount);
  noneCheck('charges', c.chargesKind, invoice.charges);
  noneCheck('rounding', c.roundingKind, invoice.rounding);
  const subtotal = numeric(invoice.subtotal),
    discount = component(c.discountKind, invoice.discount),
    charges = component(c.chargesKind, invoice.charges),
    adjustment = component(c.roundingKind, invoice.rounding);
  const adjusted =
    arithmetic &&
    subtotal !== null &&
    discount !== null &&
    charges !== null &&
    known(c.adjustmentsComplete, ['true']) &&
    known(c.subtotalScope, ['after_line_discounts_before_document_adjustments']) &&
    known(c.subtotalBasis, [c.taxMode.value === 'inclusive' ? 'gross' : 'net']) &&
    known(c.discountBasis, ['subtotal'])
      ? subtotal.minus(discount).plus(charges)
      : null;
  if (known(c.discountKind, ['percent']))
    compare(
      'FIN.DOCUMENT_DISCOUNT',
      ['discount'],
      arithmetic &&
        subtotal !== null &&
        known(c.discountBasis, ['subtotal']) &&
        rate(invoice.discountRate) !== null
        ? subtotal.mul(rate(invoice.discountRate)!)
        : null,
      invoice.discount,
      [invoice.subtotal, invoice.discountRate, c.discountKind, c.discountBasis],
      'Document percentage discount needs a known subtotal base',
    );
  const documentRate = rate(invoice.taxRate);
  const taxBase =
    adjusted !== null && policy.taxBaseRounding === 'currency' && moneyValid
      ? round(adjusted)
      : adjusted;
  const documentTax =
    adjusted !== null &&
    documentRate !== null &&
    known(c.taxBasis, ['adjusted_subtotal']) &&
    known(c.roundingStage, ['aggregate'])
      ? c.taxMode.value === 'inclusive'
        ? taxBase!.minus(taxBase!.div(new D(1).plus(documentRate)))
        : taxBase!.mul(documentRate)
      : arithmetic &&
          moneyValid &&
          known(c.taxBasis, ['sum_line_taxes']) &&
          known(c.roundingStage, ['per_line']) &&
          known(c.linesComplete, ['true']) &&
          discount?.isZero() &&
          charges?.isZero() &&
          invoice.lines.length > 0 &&
          invoice.lines.every((line) => numeric(line.tax) !== null)
        ? invoice.lines.reduce((sum, line) => sum.plus(round(numeric(line.tax)!)), new D(0))
        : null;
  compare(
    'FIN.DOCUMENT_TAX',
    ['tax'],
    documentTax,
    invoice.tax,
    [
      invoice.subtotal,
      invoice.discount,
      invoice.charges,
      invoice.taxRate,
      c.taxMode,
      c.taxBasis,
      c.subtotalBasis,
      c.adjustmentsComplete,
      c.roundingStage,
      ...invoice.lines.map((line) => line.tax),
    ],
    'Aggregate tax needs a supported rate, adjusted-subtotal base and aggregate rounding; mixed tax rates require explicit groups',
  );
  const expectedTotal =
    adjusted !== null && adjustment !== null && known(c.roundingStage, ['per_line', 'aggregate'])
      ? c.taxMode.value === 'inclusive'
        ? adjusted.plus(adjustment)
        : numeric(invoice.tax) !== null
          ? adjusted.plus(numeric(invoice.tax)!).plus(adjustment)
          : null
      : null;
  compare(
    'FIN.TOTAL',
    ['subtotal', 'discount', 'charges', 'tax', 'rounding', 'total'],
    expectedTotal,
    invoice.total,
    [
      invoice.subtotal,
      invoice.discount,
      invoice.charges,
      invoice.tax,
      invoice.rounding,
      c.discountKind,
      c.discountBasis,
      c.chargesKind,
      c.roundingKind,
      c.taxMode,
      c.subtotalBasis,
      c.subtotalScope,
      c.adjustmentsComplete,
      c.signConvention,
      c.roundingStage,
    ],
    'Total needs evidenced component completeness and matching inclusive/exclusive bases; absent adjustments are not assumed zero',
  );
  return results;
}
