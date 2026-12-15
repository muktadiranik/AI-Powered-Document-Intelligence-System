import { Decimal } from 'decimal.js';
import {
  comparisonProfileSchema,
  comparisonRecordSchema,
  comparisonFields,
  decimalStringSchema,
} from '@docintel/contracts';
import type {
  ComparisonProfile,
  ComparisonRecord,
  ComparisonValue,
  ComparisonEvidence,
  ReconciliationStatus,
} from '@docintel/contracts';
import { validFinancialDate } from '../validation/financial.js';
const D = Decimal.clone({ precision: 100, rounding: Decimal.ROUND_HALF_EVEN });
export class ReconciliationError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export const emptyComparisonValue = (reason = 'missing'): ComparisonValue => ({
  raw: null,
  value: null,
  evidence: [],
  unavailableReason: reason,
});
export const populated = (f: ComparisonValue) =>
  f.value !== null &&
  f.value.trim() !== '' &&
  f.evidence.length > 0 &&
  f.unavailableReason === null;
const number = (f: ComparisonValue) =>
  populated(f) && decimalStringSchema.safeParse(f.value).success ? new D(f.value!) : null;
export function normalizeComparison(value: string, p: ComparisonProfile, identifier = false) {
  let text = p.normalization.nfkc ? value.normalize('NFKC') : value;
  if (p.normalization.trim) text = text.trim();
  if (p.normalization.collapseWhitespace) text = text.replace(/\s+/g, ' ');
  if (p.normalization.caseFold === 'upper') text = text.toUpperCase();
  if (p.normalization.caseFold === 'lower') text = text.toLowerCase();
  if (identifier && p.normalization.identifierSeparators === 'remove_spaces_hyphens')
    text = text.replace(/[\s-]/g, '');
  return text;
}
const sourceEvidence = (values: ComparisonValue[]) => [
  ...new Map(values.flatMap((v) => v.evidence).map((e) => [e.id, e])).values(),
];
export interface FieldDifference {
  required: boolean;
  field: string;
  status: 'equal' | 'different' | 'insufficient_evidence' | 'ambiguous';
  left: ComparisonValue;
  right: ComparisonValue;
  comparedRight: string | null;
  difference: string | null;
  tolerance: string;
  reason: string;
  exchangeRate: ComparisonProfile['exchangeRates'][number] | null;
}
export interface ReconciledResult {
  status: ReconciliationStatus;
  leftIds: string[];
  rightIds: string[];
  reasons: string[];
  differences: FieldDifference[];
  lineDifferences: FieldDifference[];
  evidence: ComparisonEvidence[];
  normalizedKeys: { left: (string | null)[]; right: (string | null)[] };
}
export interface ReconciliationReport {
  schemaVersion: 'reconciliation-result-1.0';
  results: ReconciledResult[];
  verifiedTotals: Record<
    string,
    { left: string; right: string; leftRecords: number; rightRecords: number }
  >;
  normalization: ComparisonProfile['normalization'];
}
function key(record: ComparisonRecord, fields: string[], p: ComparisonProfile) {
  const values = fields.map((k) => record.fields[k as keyof typeof record.fields]);
  return values.every(populated)
    ? JSON.stringify(
        values.map((v, i) => normalizeComparison(v.value!, p, fields[i] === 'invoiceNumber')),
      )
    : null;
}
function equivalent(
  a: ComparisonValue,
  b: ComparisonValue,
  p: ComparisonProfile,
  monetary: boolean,
) {
  const x = number(a),
    y = number(b);
  return monetary && x !== null && y !== null
    ? x.eq(y)
    : populated(a) &&
        populated(b) &&
        normalizeComparison(a.value!, p) === normalizeComparison(b.value!, p);
}
function fingerprint(record: ComparisonRecord, p: ComparisonProfile) {
  return JSON.stringify({
    fields: comparisonFields.map((f) =>
      record.fields[f].value === null
        ? null
        : normalizeComparison(record.fields[f].value!, p, f === 'invoiceNumber'),
    ),
    lines: record.lines.map((l) => Object.values(l.fields).map((f) => f.value)),
  });
}
function aggregate(records: ComparisonRecord[], p: ComparisonProfile, side: 'left' | 'right') {
  if (!p.aggregation || p.aggregation.side !== side) return records;
  const groups = new Map<string, ComparisonRecord[]>();
  for (const r of records) {
    const k = key(r, p.aggregation.groupBy, p) ?? `unknown:${r.id}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const output: ComparisonRecord[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      output.push(group[0]!);
      continue;
    }
    const row = structuredClone(group[0]!);
    row.id = `aggregate:${group[0]!.id}`;
    row.memberIds = group.flatMap((r) => r.memberIds);
    row.lines = group.flatMap((r) => r.lines);
    row.warnings = [...new Set(group.flatMap((r) => r.warnings))];
    if (
      !p.aggregation.allowDuplicateRows &&
      new Set(group.map((r) => fingerprint(r, p))).size !== group.length
    )
      row.warnings.push('DUPLICATE_AGGREGATION_MEMBERS');
    for (const field of comparisonFields) {
      const values = group.map((r) => r.fields[field]);
      if (p.aggregation.sumFields.includes(field as 'subtotal' | 'tax' | 'total')) {
        if (values.every((v) => number(v) !== null))
          row.fields[field] = {
            raw: null,
            value: values.reduce((sum, v) => sum.plus(number(v)!), new D(0)).toFixed(),
            evidence: sourceEvidence(values),
            unavailableReason: null,
          };
        else
          row.fields[field] = {
            ...emptyComparisonValue('aggregate has missing or invalid operands'),
            evidence: sourceEvidence(values),
          };
      } else if (
        values.every((v) =>
          equivalent(values[0]!, v, p, ['subtotal', 'tax', 'total'].includes(field)),
        )
      )
        row.fields[field] = { ...values[0]!, evidence: sourceEvidence(values) };
      else
        row.fields[field] = {
          ...emptyComparisonValue('aggregate invariant is missing or conflicting'),
          evidence: sourceEvidence(values),
        };
    }
    output.push(row);
  }
  return output;
}
function conversion(a: ComparisonRecord, b: ComparisonRecord, p: ComparisonProfile) {
  const left = a.fields.currency,
    right = b.fields.currency;
  if (
    !populated(left) ||
    !populated(right) ||
    !/^[A-Z]{3}$/.test(left.value!) ||
    !/^[A-Z]{3}$/.test(right.value!) ||
    !Object.hasOwn(p.rounding.currencyPrecision, left.value!) ||
    !Object.hasOwn(p.rounding.currencyPrecision, right.value!)
  )
    return { known: false, rate: null, same: false };
  if (left.value === right.value) return { known: true, rate: null, same: true };
  const rates = p.exchangeRates.filter(
    (r) =>
      r.from === right.value &&
      r.to === left.value &&
      validFinancialDate(r.effectiveDate) &&
      populated(a.fields.date) &&
      populated(b.fields.date) &&
      a.fields.date.value === r.effectiveDate &&
      b.fields.date.value === r.effectiveDate &&
      new D(r.rate).gt(0),
  );
  return { known: rates.length === 1, rate: rates.length === 1 ? rates[0]! : null, same: false };
}
function compare(
  field: string,
  a: ComparisonValue,
  b: ComparisonValue,
  required: boolean,
  tolerance: string,
  left: ComparisonRecord,
  right: ComparisonRecord,
  p: ComparisonProfile,
): FieldDifference {
  const out: FieldDifference = {
    required,
    field,
    left: a,
    right: b,
    comparedRight: null,
    difference: null,
    tolerance,
    status: 'insufficient_evidence',
    reason: 'Missing, ambiguous or unsupported observation',
    exchangeRate: null,
  };
  if (!populated(a) || !populated(b)) {
    return out;
  }
  const fx = conversion(left, right, p);
  if (field === 'currency') {
    out.status =
      fx.same || fx.rate
        ? 'equal'
        : /^[A-Z]{3}$/.test(a.value!) &&
            /^[A-Z]{3}$/.test(b.value!) &&
            Object.hasOwn(p.rounding.currencyPrecision, a.value!) &&
            Object.hasOwn(p.rounding.currencyPrecision, b.value!)
          ? 'different'
          : 'insufficient_evidence';
    out.reason = fx.rate
      ? 'Explicit dated exchange rate permits monetary comparison; original currencies retained'
      : 'Compared explicit currency codes';
    out.exchangeRate = fx.rate;
    return out;
  }
  if (
    ['subtotal', 'tax', 'total', 'quantity', 'unitPrice', 'taxAmount', 'amount'].includes(field)
  ) {
    const x = number(a),
      y = number(b);
    if (x === null || y === null) return out;
    const monetary = field !== 'quantity';
    if (monetary && !fx.known) {
      out.reason = 'Currencies differ or are unknown; no applicable explicit rate';
      return out;
    }
    let compared = y;
    if (monetary && fx.rate) {
      const code = left.fields.currency.value!;
      if (!Object.hasOwn(p.rounding.currencyPrecision, code)) {
        out.reason = 'FX target currency precision is not configured';
        return out;
      }
      compared = y
        .mul(fx.rate.rate)
        .toDecimalPlaces(
          p.rounding.currencyPrecision[code]!,
          p.rounding.mode === 'half_even' ? Decimal.ROUND_HALF_EVEN : Decimal.ROUND_HALF_UP,
        );
      out.exchangeRate = fx.rate;
    }
    const delta = compared.minus(x);
    out.comparedRight = compared.toFixed();
    out.difference = delta.toFixed();
    out.status = delta.abs().lte(tolerance) ? 'equal' : 'different';
    out.reason = 'Decimal comparison; difference is compared right minus left';
    return out;
  }
  if (field === 'date') {
    if (!validFinancialDate(a.value!) || !validFinancialDate(b.value!)) return out;
    const days = Math.abs(Date.parse(a.value!) - Date.parse(b.value!)) / 86400000;
    out.status = days <= p.dateToleranceDays ? 'equal' : 'different';
    out.tolerance = String(p.dateToleranceDays);
    out.difference = String((Date.parse(b.value!) - Date.parse(a.value!)) / 86400000);
    out.reason = 'ISO date comparison; difference and tolerance are days';
    return out;
  }
  out.status =
    normalizeComparison(a.value!, p, ['invoiceNumber', 'code'].includes(field)) ===
    normalizeComparison(b.value!, p, ['invoiceNumber', 'code'].includes(field))
      ? 'equal'
      : 'different';
  out.reason = 'Compared under recorded normalization profile';
  return out;
}
function compareLines(
  a: ComparisonRecord,
  b: ComparisonRecord,
  p: ComparisonProfile,
): FieldDifference[] {
  if (!p.lineItems.enabled) return [];
  const lineKey = (line: ComparisonRecord['lines'][number]) =>
    populated(line.fields.code)
      ? `code:${normalizeComparison(line.fields.code.value!, p, true)}`
      : p.lineItems.fallback === 'exact_description' && populated(line.fields.description)
        ? `description:${normalizeComparison(line.fields.description.value!, p)}`
        : null;
  const group = (lines: ComparisonRecord['lines']) => {
    const m = new Map<string, typeof lines>();
    for (const line of lines) {
      const k = lineKey(line) ?? `unknown:${line.id}`;
      m.set(k, [...(m.get(k) ?? []), line]);
    }
    return m;
  };
  const left = group(a.lines),
    right = group(b.lines),
    differences: FieldDifference[] = [];
  if (!a.lines.length || !b.lines.length)
    return [
      {
        field: 'lineItems',
        required: true,
        left: emptyComparisonValue(),
        right: emptyComparisonValue(),
        comparedRight: null,
        difference: null,
        tolerance: '0',
        status: 'insufficient_evidence',
        reason: 'Line items missing on at least one side',
        exchangeRate: null,
      },
    ];
  for (const k of new Set([...left.keys(), ...right.keys()])) {
    const l = left.get(k) ?? [],
      r = right.get(k) ?? [];
    const summarize = (list: typeof l) => {
      const first = structuredClone(list[0]!);
      for (const field of ['quantity', 'amount', 'tax'] as const) {
        const values = list.map((line) => line.fields[field]);
        first.fields[field] = values.every((v) => number(v) !== null)
          ? {
              raw: null,
              value: values.reduce((sum, v) => sum.plus(number(v)!), new D(0)).toFixed(),
              evidence: sourceEvidence(values),
              unavailableReason: null,
            }
          : emptyComparisonValue('line aggregate has missing operands');
      }
      for (const field of ['unitPrice', 'unit', 'description', 'code'] as const) {
        const values = list.map((line) => line.fields[field]);
        if (!values.every((v) => equivalent(values[0]!, v, p, field === 'unitPrice')))
          first.fields[field] = emptyComparisonValue('line aggregate invariant differs');
        else first.fields[field].evidence = sourceEvidence(values);
      }
      return first;
    };
    if (
      k.startsWith('unknown:') ||
      !l.length ||
      !r.length ||
      (p.lineItems.aggregation === 'none' && (l.length > 1 || r.length > 1))
    ) {
      differences.push({
        field: `lineItems.${k}`,
        required: true,
        left: l[0]?.fields.description ?? emptyComparisonValue(),
        right: r[0]?.fields.description ?? emptyComparisonValue(),
        status: k.startsWith('unknown:')
          ? 'insufficient_evidence'
          : l.length > 1 || r.length > 1
            ? 'ambiguous'
            : 'different',
        reason:
          'Missing line key, missing counterpart or duplicate line key; position is not a fallback',
        comparedRight: null,
        difference: null,
        tolerance: '0',
        exchangeRate: null,
      });
      continue;
    }
    const x = l.length > 1 ? summarize(l) : l[0]!,
      y = r.length > 1 ? summarize(r) : r[0]!;
    for (const rule of p.lineItems.fields) {
      const d = compare(
        rule.field,
        x.fields[rule.field],
        y.fields[rule.field],
        rule.required,
        rule.tolerance,
        a,
        b,
        p,
      );
      d.field = `lineItems.${k}.${rule.field}`;
      differences.push(d);
    }
  }
  return differences;
}
function nameScore(a: string, b: string, p: ComparisonProfile) {
  const tokenize = (v: string) =>
    new Set(
      normalizeComparison(v, p)
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean),
    );
  const x = tokenize(a),
    y = tokenize(b);
  return x.size && y.size ? [...x].filter((t) => y.has(t)).length / new Set([...x, ...y]).size : 0;
}
function proposal(a: ComparisonRecord, b: ComparisonRecord, p: ComparisonProfile) {
  const id =
    populated(a.fields.invoiceNumber) &&
    populated(b.fields.invoiceNumber) &&
    normalizeComparison(a.fields.invoiceNumber.value!, p, true) ===
      normalizeComparison(b.fields.invoiceNumber.value!, p, true);
  const party =
    populated(a.fields.supplier) &&
    populated(b.fields.supplier) &&
    nameScore(a.fields.supplier.value!, b.fields.supplier.value!, p) >= p.fuzzy.nameThreshold;
  const amount = number(a.fields.total),
    other = number(b.fields.total);
  const supports =
    party &&
    amount !== null &&
    other !== null &&
    amount.eq(other) &&
    populated(a.fields.currency) &&
    populated(b.fields.currency) &&
    a.fields.currency.value === b.fields.currency.value &&
    populated(a.fields.date) &&
    populated(b.fields.date) &&
    validFinancialDate(a.fields.date.value!) &&
    a.fields.date.value === b.fields.date.value;
  return id || supports;
}
export function reconcileRecords(
  leftInput: unknown,
  rightInput: unknown,
  configuration: ComparisonProfile,
): ReconciliationReport {
  const p = comparisonProfileSchema.parse(configuration);
  if (Buffer.byteLength(JSON.stringify([leftInput, rightInput])) > 32_000_000)
    throw new ReconciliationError('RECONCILIATION_INPUT_LIMIT');
  const parse = (input: unknown) => {
    if (!Array.isArray(input) || input.length > p.maxRecordsPerSide)
      throw new ReconciliationError('RECORD_LIMIT');
    return input.map((r) => comparisonRecordSchema.parse(r));
  };
  const originalLeft = parse(leftInput),
    originalRight = parse(rightInput);
  const ids = [...originalLeft, ...originalRight].flatMap((r) => r.memberIds);
  if (new Set(ids).size !== ids.length) throw new ReconciliationError('OVERLAPPING_SOURCE_RECORDS');
  const left = aggregate(originalLeft, p, 'left'),
    right = aggregate(originalRight, p, 'right');
  const results: ReconciledResult[] = [],
    verifiedTotals: ReconciliationReport['verifiedTotals'] = {};
  const emit = (
    ls: ComparisonRecord[],
    rs: ComparisonRecord[],
    status: ReconciliationStatus,
    reasons: string[],
    differences: FieldDifference[] = [],
    lineDifferences: FieldDifference[] = [],
  ) => {
    results.push({
      status,
      leftIds: ls.flatMap((r) => r.memberIds),
      rightIds: rs.flatMap((r) => r.memberIds),
      reasons,
      differences,
      lineDifferences,
      evidence: sourceEvidence(
        [...ls, ...rs].flatMap((r) => [
          ...Object.values(r.fields),
          ...r.lines.flatMap((l) => Object.values(l.fields)),
        ]),
      ),
      normalizedKeys: {
        left: ls.map((r) => key(r, p.businessKey, p)),
        right: rs.map((r) => key(r, p.businessKey, p)),
      },
    });
  };
  const groups = (records: ComparisonRecord[]) => {
    const m = new Map<string, ComparisonRecord[]>();
    for (const r of records) {
      const k = key(r, p.businessKey, p);
      if (k !== null) m.set(k, [...(m.get(k) ?? []), r]);
    }
    return m;
  };
  const lg = groups(left),
    rg = groups(right),
    used = new Set<string>();
  for (const k of new Set([...lg.keys(), ...rg.keys()])) {
    const ls = lg.get(k) ?? [],
      rs = rg.get(k) ?? [];
    if (
      ls.length > 1 ||
      rs.length > 1 ||
      [...ls, ...rs].some((r) => r.warnings.includes('DUPLICATE_AGGREGATION_MEMBERS'))
    ) {
      emit(ls, rs, 'duplicate_candidate', [
        'Repeated business key or duplicate aggregation rows; no forced allocation',
      ]);
      [...ls, ...rs].forEach((r) => used.add(r.id));
      continue;
    }
    if (!ls.length || !rs.length) continue;
    const a = ls[0]!,
      b = rs[0]!;
    const differences = p.fields.map((rule) =>
      compare(
        rule.field,
        a.fields[rule.field],
        b.fields[rule.field],
        rule.required,
        rule.tolerance,
        a,
        b,
        p,
      ),
    );
    const lineDifferences = compareLines(a, b, p),
      all = [...differences, ...lineDifferences];
    const status = all.some((d) => d.status === 'ambiguous')
      ? 'ambiguous'
      : all.some((d) => d.status === 'different')
        ? 'mismatched'
        : all.some((d) => d.status === 'insufficient_evidence' && d.required)
          ? 'insufficient_evidence'
          : 'matched';
    emit(
      ls,
      rs,
      status,
      ['Unique exact normalized business key; field and line rules evaluated independently'],
      differences,
      lineDifferences,
    );
    used.add(a.id);
    used.add(b.id);
    if (status === 'matched') {
      const currency = a.fields.currency.value!,
        total = number(a.fields.total),
        fx = conversion(a, b, p),
        other = number(b.fields.total);
      if (total !== null && other !== null && fx.known) {
        const bucket = verifiedTotals[currency] ?? {
          left: '0',
          right: '0',
          leftRecords: 0,
          rightRecords: 0,
        };
        const compared =
          differences.find((d) => d.field === 'total')?.comparedRight ?? other.toFixed();
        bucket.left = new D(bucket.left).plus(total).toFixed();
        bucket.right = new D(bucket.right).plus(compared).toFixed();
        bucket.leftRecords += a.memberIds.length;
        bucket.rightRecords += b.memberIds.length;
        verifiedTotals[currency] = bucket;
      }
    }
  }
  const remainingLeft = left.filter((r) => !used.has(r.id)),
    remainingRight = right.filter((r) => !used.has(r.id));
  const edges = new Map<string, Set<string>>(),
    lookup = new Map([...remainingLeft, ...remainingRight].map((r) => [r.id, r]));
  let checked = 0,
    proposed = 0;
  if (p.fuzzy.enabled)
    for (const a of remainingLeft)
      for (const b of remainingRight) {
        if (++checked > 250000) throw new ReconciliationError('FUZZY_SCAN_LIMIT');
        if (proposal(a, b, p)) {
          if (++proposed > p.fuzzy.maxProposals) throw new ReconciliationError('PROPOSAL_LIMIT');
          edges.set(a.id, new Set([...(edges.get(a.id) ?? []), b.id]));
          edges.set(b.id, new Set([...(edges.get(b.id) ?? []), a.id]));
        }
      }
  const leftIds = new Set(remainingLeft.map((r) => r.id));
  for (const start of edges.keys()) {
    if (used.has(start)) continue;
    const component = [start];
    used.add(start);
    for (let i = 0; i < component.length; i++)
      for (const neighbor of edges.get(component[i]!) ?? [])
        if (!used.has(neighbor)) {
          used.add(neighbor);
          component.push(neighbor);
        }
    emit(
      component.filter((id) => leftIds.has(id)).map((id) => lookup.get(id)!),
      component.filter((id) => !leftIds.has(id)).map((id) => lookup.get(id)!),
      'ambiguous',
      ['Fuzzy/supporting evidence proposes candidates only; excluded from verified totals'],
    );
  }
  for (const r of remainingLeft)
    if (!used.has(r.id))
      emit(
        [r],
        [],
        key(r, p.businessKey, p) === null ? 'insufficient_evidence' : 'missing_from_right',
        ['No exact counterpart or supported candidate'],
      );
  for (const r of remainingRight)
    if (!used.has(r.id))
      emit(
        [],
        [r],
        key(r, p.businessKey, p) === null ? 'insufficient_evidence' : 'missing_from_left',
        ['No exact counterpart or supported candidate'],
      );
  return {
    schemaVersion: 'reconciliation-result-1.0',
    results,
    verifiedTotals,
    normalization: p.normalization,
  };
}
