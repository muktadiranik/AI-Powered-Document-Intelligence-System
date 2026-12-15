import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { datasetSchema } from '../../evaluation/schema.js';
import type { Predictions, Dataset } from '../../evaluation/schema.js';
import {
  normalize,
  allocate,
  ocrScore,
  quantile,
  ratio,
  scoreExtraction,
  multisetScore,
} from '../../evaluation/metrics.js';
import { assertSplitIsolation, loadDataset, sourcePath } from '../../evaluation/dataset.js';
import { evaluateRules } from '../../evaluation/rules.js';
const dataset = datasetSchema.parse(
  JSON.parse(await readFile('evaluation/datasets/synthetic-v1.json', 'utf8')),
);
function sample() {
  return {
    ...dataset,
    documents: [structuredClone(dataset.documents.find((d) => d.id === 'multi')!)],
  };
}
/** Oracle predictions only exercise scorer arithmetic; never used as model measurements. */
function oracle(d: Dataset): Predictions {
  return {
    schemaVersion: 'evaluation-predictions-1.0',
    datasetSha256: 'test',
    provider: {
      name: 'ORACLE-SCORER-TEST',
      model: 'none',
      promptVersion: 'none',
      schemaVersion: 'test',
      configuration: {},
    },
    documents: d.documents.map((doc) => ({
      id: doc.id,
      attempted: true,
      status: 'succeeded',
      error: null,
      usage: null,
      invoices: doc.invoices.map((i) => ({
        id: i.id,
        units: i.units,
        headers: Object.fromEntries(Object.entries(i.headers).map(([k, f]) => [k, f.value])),
        lines: i.lines.map((l) => ({
          id: l.id,
          fields: Object.fromEntries(Object.entries(l.fields).map(([k, f]) => [k, f.value])),
        })),
      })),
    })),
  };
}
describe('evaluation policies', () => {
  it('scores a receipt separately from other invoices in the same file', () => {
    const d = sample(),
      p = oracle(d);
    const s = scoreExtraction(d, p).strata['invoiceCategory:receipt']!;
    expect(s.fields.total).toMatchObject({ numerator: 1, denominator: 1 });
    expect(s.lineItems).toMatchObject({ tp: 1, fp: 0, fn: 0 });
  });
  it('marks explicit unattempted predictions not run rather than measured zeros', () => {
    const d = sample(),
      p = oracle(d);
    p.documents[0]!.attempted = false;
    p.documents[0]!.status = 'not_run';
    p.documents[0]!.invoices = [];
    expect(scoreExtraction(d, p).overall.fields.total?.value).toBeNull();
  });
  it('counts a wrong line amount without declaring correct line fields unsupported', () => {
    const d = sample(),
      p = oracle(d);
    p.documents[0]!.invoices[0]!.lines[0]!.fields.lineAmount = '61';
    const score = scoreExtraction(d, p).overall;
    expect(score.lineItems).toMatchObject({ tp: 2, fp: 1, fn: 1 });
    expect(score.unsupportedValueRate.numerator).toBe(1);
  });
  it('requires exact continuation boundaries even when partial overlap aligns fields', () => {
    const d = sample(),
      p = oracle(d);
    p.documents[0]!.invoices[0]!.units = ['page:1'];
    expect(scoreExtraction(d, p).overall.invoiceBoundaries).toMatchObject({ tp: 1, fp: 1, fn: 1 });
  });
  it('validates every frozen source checksum and split', async () =>
    expect(
      (await loadDataset('evaluation/datasets/synthetic-v1.json')).dataset.documents.length,
    ).toBeGreaterThan(14));
  it.each([
    ['total', '001.2000', '1.2'],
    ['total', '-0.00', '0'],
    ['supplierName', '  Acme  LTD ', 'ACME LTD'],
    ['invoiceNumber', 'inv-01', 'INV-01'],
    ['currency', '$', '$'],
  ])('normalizes %s without inferring facts', (k, v, w) => expect(normalize(k, v)).toBe(w));
  it('rejects invalid dates/locale numbers rather than silently converting', () => {
    expect(normalize('invoiceDate', '2026-02-30')).toMatch(/^INVALID/);
    expect(normalize('total', '1,23')).toMatch(/^INVALID/);
  });
  it('allocates maximum one-to-one matches where greedy allocation would lose a match', () => {
    expect(allocate([0, 1], [0, 1], (a, b) => a === 0 || b === 0)).toHaveLength(2);
    expect(multisetScore(['x'], ['x', 'x'])).toMatchObject({ tp: 1, fp: 1, fn: 0 });
  });
  it('uses explicit undefined empty denominators and nearest-rank percentiles', () => {
    expect(ratio(0, 0).value).toBeNull();
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(quantile([], 0.95)).toBeNull();
  });
  it('measures OCR insertions/deletions and permits rates greater than one', () => {
    expect(ocrScore('cat dog', 'cat')).toMatchObject({
      wer: { numerator: 1, denominator: 2, value: 0.5 },
    });
    expect(ocrScore('a', 'a b c').wer.value).toBe(2);
  });
  it('does not report unsupported model evaluation as zero or perfect accuracy', () => {
    const result = scoreExtraction(sample(), null).overall;
    expect(result.status).toBe('not_run');
    expect(result.fields.total?.denominator).toBe(2);
    expect(result.fields.total?.value).toBeNull();
  });
  it('includes failed/missing document predictions in gold field and boundary denominators', () => {
    const d = sample(),
      p = oracle(d);
    p.documents[0]!.status = 'failed';
    p.documents[0]!.invoices = [];
    const r = scoreExtraction(d, p).overall;
    expect(r.fields.total).toMatchObject({ numerator: 0, denominator: 2, value: 0 });
    expect(r.missingValueAccuracy.numerator).toBe(0);
    expect(r.invoiceBoundaries?.fn).toBe(2);
    expect(r.lineItems?.fn).toBe(3);
  });
  it('reorders lines safely and counts duplicate output rows as false positives', () => {
    const d = sample(),
      p = oracle(d),
      lines = p.documents[0]!.invoices[0]!.lines;
    lines.reverse();
    lines.push(structuredClone(lines[0]!));
    const r = scoreExtraction(d, p).overall;
    expect(r.lineItems).toMatchObject({ tp: 3, fp: 1, fn: 0 });
  });
  it('penalizes invented values and fields populated despite uncertainty', () => {
    const d = { ...dataset, documents: [dataset.documents.find((d) => d.id === 'uncertain')!] },
      p = oracle(d);
    p.documents[0]!.invoices[0]!.headers.currency = 'USD';
    p.documents[0]!.invoices[0]!.headers.invented = 'secret';
    const r = scoreExtraction(d, p).overall;
    expect(r.unsupportedValueRate.numerator).toBe(2);
    expect(r.fields.currency?.numerator).toBe(0);
  });
  it('penalizes false-positive invoice boundaries without reusing an invoice', () => {
    const d = sample(),
      p = oracle(d);
    p.documents[0]!.invoices.push(structuredClone(p.documents[0]!.invoices[0]!));
    expect(scoreExtraction(d, p).overall.invoiceBoundaries).toMatchObject({ tp: 2, fp: 1, fn: 0 });
  });
  it.each(['sha256', 'templateFamily', 'nearDuplicateGroup'] as const)(
    'rejects cross-split %s leakage',
    (key) => {
      const d = structuredClone(dataset);
      const a = d.documents[0]!,
        b = d.documents.find((d) => d.split === 'held_out')!;
      b[key] = a[key];
      expect(() => assertSplitIsolation(d)).toThrow(/leakage/);
    },
  );
  it('rejects near-identical cross-split transcripts despite different IDs and hashes', () => {
    const d = structuredClone(dataset),
      a = d.documents[0]!,
      b = d.documents.find((d) => d.split === 'held_out')!;
    a.transcripts = [
      {
        unit: 'page:1',
        text: 'A long shared template contains many separate words printed for the customer and supplier on every document in this controlled example',
      },
    ];
    b.transcripts = a.transcripts;
    expect(() => assertSplitIsolation(d)).toThrow(/Near-identical/);
  });
  it('rejects paths outside the workspace', () =>
    expect(() => sourcePath(process.cwd(), '../private.pdf')).toThrow(/escapes/));
  it('scores independently authored deterministic-rule labels against the production engines', async () => {
    const r = await evaluateRules();
    expect(r.validation.exactOutcomeAccuracy.value).toBe(1);
    expect(r.reconciliation.allOutcomes.fp).toBe(0);
    expect(r.duplicates.detection.fp).toBe(0);
    expect(r.reconciliation.ambiguousMatchRate.value).toBe(0.25);
  });
});
