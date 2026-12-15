import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { loadDataset, sha256 } from './dataset.js';
import { predictionSchema } from './schema.js';
import { scoreExtraction } from './metrics.js';
const args = process.argv.slice(2),
  get = (k: string, f: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? (args[i + 1] ?? f) : f;
  };
const path = get('--run', '');
if (!path) throw Error('--run must point to the recorded normalization results.json');
const source = z
  .object({
    schemaVersion: z.literal('evaluation-report-1.0'),
    runId: z.string(),
    dataset: z.object({ sha256: z.string(), split: z.enum(['development', 'held_out']) }),
  })
  .passthrough()
  .parse(JSON.parse(await readFile(path, 'utf8')));
const loaded = await loadDataset(get('--dataset', 'evaluation/datasets/synthetic-v1.json'));
if (source.dataset.sha256 !== loaded.digest)
  throw Error('Normalization run and dataset revision differ');
const predictionPath = get('--predictions', '');
const predictionBytes = predictionPath ? await readFile(predictionPath) : null;
const predictions = predictionBytes
  ? predictionSchema.parse(JSON.parse(predictionBytes.toString('utf8')))
  : null;
if (predictions && predictions.datasetSha256 !== loaded.digest)
  throw Error('Predictions refer to a different dataset');
if (
  predictions &&
  new Set(predictions.documents.map((d) => d.id)).size !== predictions.documents.length
)
  throw Error('Duplicate prediction document IDs');
if (predictions?.documents.some((d) => !loaded.dataset.documents.some((g) => g.id === d.id)))
  throw Error('Unknown prediction document');
const dataset = {
  ...loaded.dataset,
  documents: loaded.dataset.documents.filter((d) => d.split === source.dataset.split),
};
const report = {
  schemaVersion: 'extraction-score-report-1.0',
  at: new Date().toISOString(),
  command: ['node', '--import', 'tsx', 'evaluation/score.ts', ...args],
  parentNormalizationReport: path,
  parentRunId: source.runId,
  datasetSha256: loaded.digest,
  predictionsSha256: predictionBytes ? sha256(predictionBytes) : null,
  scorerSourceSha256: sha256(await readFile('evaluation/metrics.ts')),
  provider: predictions?.provider ?? { status: 'not_run' },
  usage: predictions?.documents.map((d) => ({ id: d.id, usage: d.usage })) ?? null,
  extraction: scoreExtraction(dataset, predictions),
  scope: 'Rescoring an existing prediction snapshot; no uploads, parsing, OCR or model calls occur',
};
const output = get('--output', `test-results/scores/${report.at.replace(/[:.]/g, '-')}`);
await mkdir(output, { recursive: true });
await writeFile(`${output}/results.json`, JSON.stringify(report, null, 2));
const fmt = (r: { value: number | null; numerator: number; denominator: number }) =>
  r.value === null
    ? `not run (${r.denominator} labeled slots)`
    : `${(r.value * 100).toFixed(2)}% (${r.numerator}/${r.denominator})`;
await writeFile(
  `${output}/report.md`,
  [
    `# Extraction score ${report.at}`,
    '',
    report.scope,
    `Dataset ${loaded.dataset.id}/${loaded.dataset.version}; ${source.dataset.split}; parent ${source.runId}.`,
    '',
    `Status: ${report.extraction.overall.status}.`,
    '',
    '| Stratum | Field | Accuracy |',
    '|---|---|---|',
    ...Object.entries({ overall: report.extraction.overall, ...report.extraction.strata }).flatMap(
      ([s, r]) => Object.entries(r.fields).map(([k, v]) => `| ${s} | ${k} | ${fmt(v)} |`),
    ),
    '',
    `Missing-value accuracy: ${fmt(report.extraction.overall.missingValueAccuracy)}.`,
    `Unsupported-value rate: ${fmt(report.extraction.overall.unsupportedValueRate)}.`,
    `Line PRF: ${JSON.stringify(report.extraction.overall.lineItems)}.`,
    `Boundary PRF: ${JSON.stringify(report.extraction.overall.invoiceBoundaries)}.`,
    `Usage/cost: ${JSON.stringify(report.usage)}; billed cost is never inferred.`,
    '',
    'Machine results include all per-stratum null/unsupported/line/boundary metrics and denominators. Source-document category strata and invoice-category strata are distinct; heterogeneous-file invoice cohorts can overlap.',
  ].join('\n') + '\n',
);
console.log(
  JSON.stringify({
    output,
    status: report.extraction.overall.status,
    invoiceCategoryCohorts: Object.keys(report.extraction.strata).filter((k) =>
      k.startsWith('invoiceCategory:'),
    ),
  }),
);
