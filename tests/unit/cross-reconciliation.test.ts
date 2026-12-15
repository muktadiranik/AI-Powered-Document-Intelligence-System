import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  comparisonFields,
  comparisonLineFields,
  comparisonProfileSchema,
  correctionRequestSchema,
} from '@docintel/contracts';
import type {
  ComparisonRecord,
  ComparisonValue,
  SpreadsheetMapping,
  Intermediate,
} from '@docintel/contracts';
import {
  reconcileRecords,
  defaultComparisonProfile,
  emptyComparisonValue,
  mapSpreadsheetRow,
  resolveSheetColumns,
} from '@docintel/business';
const profile = () => structuredClone(defaultComparisonProfile);
function record(number = 'INV-001', total = '120', supplier = 'Acme Supplies'): ComparisonRecord {
  const id = randomUUID(),
    documentId = randomUUID();
  const value = (name: string, value: string): ComparisonValue => ({
    raw: value,
    value,
    unavailableReason: null,
    evidence: [
      {
        id: `${id}:${name}`,
        documentId,
        versionId: id,
        artifactId: randomUUID(),
        locator: { page: 1, box: [0, 0, 1, 1] },
        quote: value,
      },
    ],
  });
  const fields = {
    invoiceNumber: number,
    supplier,
    supplierIdentity: 'vendor:acme',
    customer: 'Customer Company',
    date: '2026-12-13',
    currency: 'USD',
    subtotal: '100',
    tax: '20',
    total,
  };
  const line = {
    code: 'SKU-1',
    description: 'Widget',
    unit: 'EA',
    quantity: '2',
    unitPrice: '50',
    tax: '20',
    amount: '100',
  };
  return {
    id,
    documentId,
    versionId: id,
    memberIds: [id],
    fields: Object.fromEntries(
      comparisonFields.map((f) => [f, value(f, fields[f])]),
    ) as ComparisonRecord['fields'],
    lines: [
      {
        id: `${id}:line`,
        fields: Object.fromEntries(
          comparisonLineFields.map((f) => [f, value(f, line[f])]),
        ) as ComparisonRecord['lines'][number]['fields'],
      },
    ],
    warnings: [],
  };
}
const set = (value: ComparisonValue, text: string) => ({ ...value, value: text, raw: text });
describe('cross-document matching and comparison', () => {
  it('matches reordered records with repeated amounts by normalized identifiers, retaining originals', () => {
    const left = [record('0001'), record('0002')],
      right = [record('0002'), record(' 0001 ')];
    const original = structuredClone([left, right]);
    const result = reconcileRecords(left, right, profile());
    expect(result.results.map((r) => r.status)).toEqual(['matched', 'matched']);
    expect(result.verifiedTotals.USD).toMatchObject({
      left: '240',
      right: '240',
      leftRecords: 2,
      rightRecords: 2,
    });
    expect([left, right]).toEqual(original);
    expect(result.results[0]!.differences.find((d) => d.field === 'invoiceNumber')!.right.raw).toBe(
      ' 0001 ',
    );
  });
  it('preserves leading zeroes and records explicit normalization rules', () => {
    const p = profile();
    p.fuzzy.enabled = false;
    expect(
      reconcileRecords([record('0001')], [record('1')], p).results.map((r) => r.status),
    ).toEqual(['missing_from_right', 'missing_from_left']);
    p.normalization.identifierSeparators = 'remove_spaces_hyphens';
    expect(reconcileRecords([record('INV-001')], [record('INV001')], p).results[0]!.status).toBe(
      'matched',
    );
  });
  it('finds missing invoices on both sides without allocating by total', () => {
    const result = reconcileRecords([record('A-001', '10')], [record('A-002', '20')], profile());
    expect(result.results.map((r) => r.status)).toEqual([
      'missing_from_right',
      'missing_from_left',
    ]);
    expect(result.verifiedTotals).toEqual({});
  });
  it('keeps fuzzy party/name candidates ambiguous even if only one proposal exists', () => {
    const p = profile();
    p.fuzzy.nameThreshold = 0.5;
    const a = record('A-001', '120', 'Acme Supplies'),
      b = record('B-001', '120', 'Acme Supplies Limited');
    expect(reconcileRecords([a], [b], p).results[0]!.status).toBe('ambiguous');
    expect(reconcileRecords([a], [b], p).verifiedTotals).toEqual({});
  });
  it('represents ambiguous names and equal totals as a candidate component, never forced pairs', () => {
    const left = [record('A1'), record('A2')],
      right = [record('B1'), record('B2')];
    const report = reconcileRecords(left, right, profile());
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      status: 'ambiguous',
      leftIds: expect.any(Array),
      rightIds: expect.any(Array),
    });
    expect(report.verifiedTotals).toEqual({});
  });
  it('quarantines duplicate spreadsheet keys and excludes them from totals', () => {
    const report = reconcileRecords([record()], [record(), record()], profile());
    expect(report.results[0]!.status).toBe('duplicate_candidate');
    expect(report.verifiedTotals).toEqual({});
    expect(report.results[0]!.rightIds).toHaveLength(2);
  });
  it('returns insufficient evidence for unknown identifiers instead of manufacturing matches', () => {
    const a = record();
    a.fields.invoiceNumber = emptyComparisonValue('missing');
    const p = profile();
    p.fuzzy.enabled = false;
    expect(reconcileRecords([a], [], p).results[0]!.status).toBe('insufficient_evidence');
  });
  it('reports decimal differences, tolerance and source evidence', () => {
    const a = record(),
      b = record();
    b.fields.total = set(b.fields.total, '120.02');
    const p = profile();
    p.fields.find((r) => r.field === 'total')!.tolerance = '0.01';
    const result = reconcileRecords([a], [b], p).results[0]!;
    expect(result.status).toBe('mismatched');
    expect(result.differences.find((d) => d.field === 'total')).toMatchObject({
      difference: '0.02',
      tolerance: '0.01',
      left: expect.any(Object),
      right: expect.any(Object),
    });
    expect(result.evidence.length).toBeGreaterThan(0);
    b.fields.total.value = '120.01';
    expect(reconcileRecords([a], [b], p).results[0]!.status).toBe('matched');
  });
  it('does not convert currency without an explicit applicable source/rate/date', () => {
    const a = record(),
      b = record();
    b.fields.currency = set(b.fields.currency, 'EUR');
    const r = reconcileRecords([a], [b], profile());
    expect(r.results[0]!.status).toBe('mismatched');
    expect(r.results[0]!.differences.find((d) => d.field === 'total')!.status).toBe(
      'insufficient_evidence',
    );
    expect(r.verifiedTotals).toEqual({});
  });
  it('converts right monetary fields only under the explicit dated profile and retains original values', () => {
    const a = record(),
      b = record();
    b.fields.currency = set(b.fields.currency, 'EUR');
    const p = profile();
    p.exchangeRates = [
      {
        from: 'EUR',
        to: 'USD',
        rate: '2',
        source: 'Controlled FX fixture',
        effectiveDate: '2026-12-13',
      },
    ];
    for (const f of ['subtotal', 'tax', 'total'] as const)
      b.fields[f] = set(b.fields[f], String(Number(b.fields[f].value) / 2));
    for (const f of ['unitPrice', 'tax', 'amount'] as const)
      b.lines[0]!.fields[f] = set(
        b.lines[0]!.fields[f],
        String(Number(b.lines[0]!.fields[f].value) / 2),
      );
    const report = reconcileRecords([a], [b], p);
    expect(report.results[0]!.status).toBe('matched');
    expect(report.verifiedTotals.USD?.right).toBe('120');
    expect(b.fields.total.value).toBe('60');
    p.exchangeRates[0]!.effectiveDate = '2026-12-12';
    expect(reconcileRecords([a], [b], p).results[0]!.status).toBe('mismatched');
  });
  it('compares dates explicitly and rejects invalid numeric observations', () => {
    const a = record(),
      b = record();
    b.fields.date.value = '2026-12-14';
    expect(reconcileRecords([a], [b], profile()).results[0]!.status).toBe('mismatched');
    b.fields.date.value = '2026-12-13';
    b.fields.total.value = 'NaN';
    expect(reconcileRecords([a], [b], profile()).results[0]!.status).toBe('insufficient_evidence');
  });
  it('matches reordered product codes and reports line differences', () => {
    const a = record(),
      b = record();
    const l = structuredClone(a.lines[0]!);
    l.id = 'other-line';
    l.fields.code = set(l.fields.code, 'SKU-2');
    a.lines.push(l);
    const r = structuredClone(b.lines[0]!);
    r.id = 'right-other';
    r.fields.code = set(r.fields.code, 'SKU-2');
    b.lines.unshift(r);
    expect(reconcileRecords([a], [b], profile()).results[0]!.status).toBe('matched');
    b.lines[0]!.fields.quantity.value = '5';
    expect(reconcileRecords([a], [b], profile()).results[0]!.status).toBe('mismatched');
  });
  it('requires documented exact-description fallback and never uses line position', () => {
    const a = record(),
      b = record();
    a.lines[0]!.fields.code = emptyComparisonValue();
    b.lines[0]!.fields.code = emptyComparisonValue();
    const p = profile();
    expect(reconcileRecords([a], [b], p).results[0]!.status).toBe('insufficient_evidence');
    p.lineItems.fallback = 'exact_description';
    expect(reconcileRecords([a], [b], p).results[0]!.status).toBe('matched');
  });
  it('marks repeated line keys ambiguous unless a profile explicitly sums them', () => {
    const a = record(),
      b = record();
    b.lines[0]!.fields.quantity.value = '1';
    b.lines[0]!.fields.amount.value = '50';
    const copy = structuredClone(b.lines[0]!);
    copy.id = 'second-row';
    b.lines.push(copy);
    const p = profile();
    expect(reconcileRecords([a], [b], p).results[0]!.status).toBe('ambiguous');
    p.lineItems.aggregation = 'sum_same_key';
    expect(reconcileRecords([a], [b], p).results[0]!.status).toBe('matched');
  });
  it('performs one-to-many matching only under an explicit aggregation profile', () => {
    const a = record(),
      b = record(),
      c = record();
    for (const r of [b, c]) {
      r.fields.subtotal.value = '50';
      r.fields.tax.value = '10';
      r.fields.total.value = '60';
      r.lines[0]!.fields.quantity.value = '1';
      r.lines[0]!.fields.amount.value = '50';
    }
    const p = profile();
    expect(reconcileRecords([a], [b, c], p).results[0]!.status).toBe('duplicate_candidate');
    p.aggregation = {
      side: 'right',
      groupBy: ['invoiceNumber', 'supplier', 'currency'],
      sumFields: ['subtotal', 'tax', 'total'],
      lineItems: 'concatenate',
      allowDuplicateRows: true,
    };
    p.lineItems.aggregation = 'sum_same_key';
    const report = reconcileRecords([a], [b, c], p);
    expect(report.results[0]!.status).toBe('matched');
    expect(report.verifiedTotals.USD).toMatchObject({
      leftRecords: 1,
      rightRecords: 2,
      right: '120',
    });
    p.aggregation.allowDuplicateRows = false;
    expect(reconcileRecords([a], [b, c], p).results[0]!.status).toBe('duplicate_candidate');
  });
  it('rejects overlapping physical records and unsafe profiles', () => {
    const a = record();
    expect(() => reconcileRecords([a], [a], profile())).toThrow('OVERLAPPING_SOURCE_RECORDS');
    const p = profile();
    p.aggregation = {
      side: 'right',
      groupBy: ['invoiceNumber'],
      sumFields: ['total'],
      lineItems: 'concatenate',
      allowDuplicateRows: false,
    };
    expect(comparisonProfileSchema.safeParse(p).success).toBe(false);
    expect(
      correctionRequestSchema.safeParse({
        fromVersionId: randomUUID(),
        reason: 'Observed source correction',
        fields: {
          total: { raw: '100', value: '100', evidenceIds: [randomUUID()], unavailableReason: null },
        },
      }).success,
    ).toBe(true);
  });
});
describe('spreadsheet mappings and source provenance', () => {
  it('honors an explicit locale over earlier string-cell normalization', () => {
    const map: SpreadsheetMapping = {
      sheetOrdinal: 1,
      headerRow: 0,
      columns: Object.fromEntries(
        [...new Set([...comparisonFields, ...comparisonLineFields])].map((f) => [
          f,
          f === 'total' ? { column: 1 } : null,
        ]),
      ) as SpreadsheetMapping['columns'],
      numberLocale: 'de-DE',
      dateOrder: 'iso',
      rowsAre: 'invoice_records',
    };
    const cell = {
      raw: '1.234',
      type: 'str',
      column: 1,
      source: { row: 1, column: 1 },
      warnings: [],
      normalized: { kind: 'decimal' as const, value: '1.234' },
    };
    const r = mapSpreadsheetRow(
      { row: 1, blank: false, repeatedHeader: false, cells: [cell] },
      { documentId: randomUUID(), artifactId: randomUUID(), sheetOrdinal: 1, sheetName: 'Ledger' },
      map,
      { total: 1 },
      profile(),
    )!;
    expect(r.fields.total.value).toBe('1234');
  });
  const mapping = (): SpreadsheetMapping => ({
    sheetOrdinal: 2,
    headerRow: 1,
    columns: Object.fromEntries(
      [...new Set([...comparisonFields, ...comparisonLineFields])].map((f) => [
        f,
        f === 'invoiceNumber' ? { header: 'Invoice' } : f === 'total' ? { header: 'Total' } : null,
      ]),
    ) as SpreadsheetMapping['columns'],
    numberLocale: 'de-DE',
    dateOrder: 'dmy',
    rowsAre: 'invoice_records',
  });
  const row = (n: number, values: string[]) => ({
    row: n,
    blank: false,
    repeatedHeader: false,
    cells: values.map((raw, i) => ({
      raw,
      column: i + 1,
      address: `${String.fromCharCode(65 + i)}${n}`,
      source: { sheet: 2, row: n, column: i + 1 },
      type: 'string',
      warnings: [],
    })),
  });
  it('resolves reordered headers and preserves cell raw values, sheet and address', () => {
    const ir = { tables: [{ rows: [row(1, ['Total', 'Invoice'])] }] } as unknown as Intermediate;
    const map = mapping(),
      columns = resolveSheetColumns(ir, map, profile())!;
    const documentId = randomUUID(),
      artifactId = randomUUID();
    const record = mapSpreadsheetRow(
      row(3, ['1.234,56', '000123']),
      { documentId, artifactId, sheetOrdinal: 2, sheetName: 'Invoices' },
      map,
      columns,
      profile(),
    )!;
    expect(record.fields.total).toMatchObject({ raw: '1.234,56', value: '1234.56' });
    expect(record.fields.invoiceNumber.value).toBe('000123');
    expect(record.fields.total.evidence[0]!.locator).toMatchObject({
      sheet: 2,
      row: 3,
      address: 'A3',
    });
  });
  it('flags duplicate headers and formula values; skips structural blank/header rows', () => {
    const map = mapping(),
      context = {
        documentId: randomUUID(),
        artifactId: randomUUID(),
        sheetOrdinal: 2,
        sheetName: 'Invoices',
      };
    expect(() =>
      resolveSheetColumns(
        { tables: [{ rows: [row(1, ['Invoice', 'Total', 'Total'])] }] } as unknown as Intermediate,
        map,
        profile(),
      ),
    ).toThrow('AMBIGUOUS_OR_MISSING_HEADER');
    const r = row(2, ['INV-1', '100']);
    Object.assign(r.cells[1]!, {
      formula: '=SUM(A1)',
      cachedValue: '100',
      cachedStatus: 'potentially_stale',
    });
    expect(
      mapSpreadsheetRow(r, context, map, { invoiceNumber: 1, total: 2 }, profile())!.fields.total
        .unavailableReason,
    ).toBe('unverified_formula_or_cell_error');
    expect(mapSpreadsheetRow({ ...r, blank: true }, context, map, {}, profile())).toBeNull();
  });
});
