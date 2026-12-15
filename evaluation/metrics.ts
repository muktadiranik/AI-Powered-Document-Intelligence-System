import { Decimal } from 'decimal.js';
import type { Dataset, LabelInvoice, PredictedInvoice, Predictions } from './schema.js';
import { headerNames } from './schema.js';
export type Ratio = { numerator: number; denominator: number; value: number | null };
export const ratio = (numerator: number, denominator: number): Ratio => ({
  numerator,
  denominator,
  value: denominator ? numerator / denominator : null,
});
export function normalize(field: string, value: string | null): string | null {
  if (value === null) return null;
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (
    ['subtotal', 'tax', 'total', 'quantity', 'unitPrice', 'discount', 'lineAmount'].includes(field)
  ) {
    if (!/^-?\d+(?:\.\d+)?$/.test(text)) return `INVALID_DECIMAL:${text}`;
    return new Decimal(text).toFixed();
  }
  if (field === 'invoiceDate')
    return /^\d{4}-\d{2}-\d{2}$/.test(text) &&
      !Number.isNaN(Date.parse(text)) &&
      new Date(text).toISOString().slice(0, 10) === text
      ? text
      : `INVALID_DATE:${text}`;
  return [
    'invoiceNumber',
    'currency',
    'code',
    'supplierName',
    'customerName',
    'description',
    'unit',
  ].includes(field)
    ? text.toUpperCase()
    : text;
}
/** Maximum-cardinality one-to-one allocation, stable index order, no record reuse. */
export function allocate<L, R>(
  left: L[],
  right: R[],
  accept: (l: L, r: R) => boolean,
): [number, number][] {
  const owner = new Map<number, number>();
  function visit(i: number, seen: Set<number>): boolean {
    for (let j = 0; j < right.length; j++) {
      if (seen.has(j) || !accept(left[i]!, right[j]!)) continue;
      seen.add(j);
      if (!owner.has(j) || visit(owner.get(j)!, seen)) {
        owner.set(j, i);
        return true;
      }
    }
    return false;
  }
  left.forEach((_, i) => visit(i, new Set()));
  return [...owner].map(([j, i]) => [i, j] as [number, number]).sort((a, b) => a[0] - b[0]);
}
export function prf(tp: number, fp: number, fn: number) {
  return {
    tp,
    fp,
    fn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn),
  };
}
export function multisetScore(expected: string[], observed: string[]) {
  const pairs = allocate(expected, observed, (a, b) => a === b);
  return prf(pairs.length, observed.length - pairs.length, expected.length - pairs.length);
}
export function editDistance<T>(left: T[], right: T[]): number {
  let prev = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 0; i < left.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < right.length; j++)
      next.push(
        Math.min(next[j]! + 1, prev[j + 1]! + 1, prev[j]! + (left[i] === right[j] ? 0 : 1)),
      );
    prev = next;
  }
  return prev[right.length]!;
}
export function ocrScore(reference: string, observed: string) {
  const clean = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const a = clean(reference),
    b = clean(observed);
  const words = (s: string) => (s ? s.split(' ') : []);
  return {
    cer: ratio(editDistance([...a], [...b]), [...a].length),
    wer: ratio(editDistance(words(a), words(b)), words(a).length),
  };
}
export function quantile(values: number[], p: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}
const overlap = (a: string[], b: string[]) => {
  const x = new Set(a),
    y = new Set(b),
    intersection = [...x].filter((k) => y.has(k)).length;
  return intersection / (new Set([...x, ...y]).size || 1);
};
const strictBoundary = (a: LabelInvoice, b: PredictedInvoice) => overlap(a.units, b.units) === 1;
function lineEqual(a: LabelInvoice['lines'][number], b: PredictedInvoice['lines'][number]) {
  return Object.entries(a.fields).every(
    ([k, v]) =>
      Object.hasOwn(b.fields, k) && normalize(k, v.value) === normalize(k, b.fields[k] ?? null),
  );
}
export function scoreExtraction(dataset: Dataset, predictions: Predictions | null) {
  const compute = (docs: Dataset['documents'], category?: LabelInvoice['category']) => {
    const fields = Object.fromEntries(headerNames.map((k) => [k, { correct: 0, total: 0 }]));
    let missingCorrect = 0,
      missingTotal = 0,
      unsupported = 0,
      populated = 0,
      lineTP = 0,
      lineFP = 0,
      lineFN = 0,
      boundaryTP = 0,
      boundaryFP = 0,
      boundaryFN = 0,
      attempted = 0;
    for (const doc of docs.filter((d) => d.annotationComplete)) {
      const row = predictions?.documents.find((p) => p.id === doc.id);
      if (row?.attempted) attempted++;
      const goldInvoices = category
        ? doc.invoices.filter((i) => i.category === category)
        : doc.invoices;
      const allFound = row?.attempted ? row.invoices : [];
      const otherCategory = category
        ? new Set(
            allocate(doc.invoices, allFound, (a, b) => overlap(a.units, b.units) >= 0.5)
              .filter(([i]) => doc.invoices[i]!.category !== category)
              .map(([, j]) => j),
          )
        : new Set<number>();
      const found = allFound.filter((_, j) => !otherCategory.has(j));
      const alignment = allocate(goldInvoices, found, (a, b) => overlap(a.units, b.units) >= 0.5);
      const strict = allocate(goldInvoices, found, strictBoundary);
      boundaryTP += strict.length;
      boundaryFP += found.length - strict.length;
      boundaryFN += goldInvoices.length - strict.length;
      const aligned = new Map(alignment.map(([i, j]) => [i, found[j]!]));
      const inverse = new Map(alignment.map(([i, j]) => [j, goldInvoices[i]!]));
      goldInvoices.forEach((gold, i) => {
        const pred = aligned.get(i);
        for (const key of headerNames) {
          const expected = gold.headers[key];
          if (!expected) continue;
          fields[key]!.total++;
          const supplied = !!pred && Object.hasOwn(pred.headers, key);
          const value = pred?.headers[key] ?? null;
          const correct = supplied && normalize(key, expected.value) === normalize(key, value);
          if (correct) fields[key]!.correct++;
          if (expected.state !== 'present') {
            missingTotal++;
            if (correct) missingCorrect++;
          }
        }
        const matches = allocate(gold.lines, pred?.lines ?? [], lineEqual);
        lineTP += matches.length;
        lineFN += gold.lines.length - matches.length;
        lineFP += (pred?.lines.length ?? 0) - matches.length;
      });
      found.forEach((p, j) => {
        const gold = inverse.get(j);
        if (!gold) lineFP += p.lines.length;
        for (const [key, value] of Object.entries(p.headers)) {
          if (value === null) continue;
          populated++;
          const expected = gold?.headers[key];
          if (
            !expected ||
            expected.state !== 'present' ||
            normalize(key, expected.value) !== normalize(key, value)
          )
            unsupported++;
        }
        const linePairs = gold
          ? allocate(gold.lines, p.lines, (a, b) => {
              const code = a.fields['code']?.value,
                description = a.fields['description']?.value;
              if (code !== null && code !== undefined)
                return normalize('code', code) === normalize('code', b.fields['code'] ?? null);
              if (description !== null && description !== undefined)
                return (
                  normalize('description', description) ===
                  normalize('description', b.fields['description'] ?? null)
                );
              return lineEqual(a, b);
            })
          : [];
        const lineGold = new Map(linePairs.map(([i, k]) => [k, gold!.lines[i]!]));
        p.lines.forEach((line, k) => {
          for (const [field, value] of Object.entries(line.fields)) {
            if (value === null) continue;
            populated++;
            const expected = lineGold.get(k)?.fields[field];
            if (
              !expected ||
              expected.state !== 'present' ||
              normalize(field, expected.value) !== normalize(field, value)
            )
              unsupported++;
          }
        });
      });
    }
    const eligible = docs.filter((d) => d.annotationComplete).length;
    const measured =
      !!predictions &&
      docs.some((d) => predictions.documents.some((p) => p.id === d.id && p.attempted));
    return {
      status: measured ? 'measured' : 'not_run',
      reason: measured
        ? null
        : 'No model predictions supplied; parser output is not invoice interpretation',
      eligibleDocuments: eligible,
      attemptedDocuments: attempted,
      fields: Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [
          k,
          { ...ratio(v.correct, v.total), ...(measured ? {} : { value: null }) },
        ]),
      ),
      missingValueAccuracy: {
        ...ratio(missingCorrect, missingTotal),
        ...(measured ? {} : { value: null }),
      },
      unsupportedValueRate: {
        ...ratio(unsupported, populated),
        ...(measured ? {} : { value: null }),
      },
      lineItems: measured ? prf(lineTP, lineFP, lineFN) : null,
      invoiceBoundaries: measured ? prf(boundaryTP, boundaryFP, boundaryFN) : null,
    };
  };
  const strata: Record<string, ReturnType<typeof compute>> = {};
  for (const key of ['format', 'quality', 'category'] as const)
    for (const value of new Set(dataset.documents.map((d) => d[key])))
      strata[`${key}:${value}`] = compute(dataset.documents.filter((d) => d[key] === value));
  for (const category of new Set(
    dataset.documents.flatMap((d) => d.invoices.map((i) => i.category)),
  ))
    strata[`invoiceCategory:${category}`] = compute(
      dataset.documents.filter((d) => d.invoices.some((i) => i.category === category)),
      category,
    );
  return { policyVersion: dataset.policyVersion, overall: compute(dataset.documents), strata };
}
