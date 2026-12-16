import 'dotenv/config';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { z } from 'zod';
import { Decimal } from 'decimal.js';
import { invoiceHeaderKeys } from '@docintel/contracts';
import type { InvoiceFragment } from '@docintel/contracts';
import {
  chunkAtoms,
  digest,
  loadConfig,
  invoicePolicy,
  OpenAiInvoiceProvider,
  validateInvoiceOutput,
  groupFragments,
  invoiceContract,
} from '@docintel/business';
import type { Atom, ChunkingVersion } from '@docintel/business';

const expectedSchema = z.object({
  documentType: z.string(),
  fields: z.record(z.string(), z.string().nullable()),
  lines: z.array(z.record(z.string(), z.string().nullable())),
  ambiguousFields: z.array(z.string()).optional(),
  totalCandidates: z.array(z.string()).optional(),
});
const dataset = z
  .object({
    schemaVersion: z.literal('chunk-quality-1.0'),
    provenance: z.string(),
    documents: z.array(
      z.object({
        id: z.string(),
        pages: z.array(z.array(z.string())),
        expected: z.array(expectedSchema),
      }),
    ),
  })
  .parse(
    JSON.parse(await readFile('tests/fixtures/invoice-extraction/chunking-quality.json', 'utf8')),
  );
const rescoreAt = process.argv.indexOf('--rescore');
const replayPath = rescoreAt >= 0 ? process.argv[rescoreAt + 1] : undefined;
const replay = replayPath ? JSON.parse(await readFile(`${replayPath}/results.json`, 'utf8')) : null;
if (replay)
  assert.equal(replay.datasetSha256, digest(dataset), 'Rescoring requires the same dataset');
const live = replay ? Boolean(replay.live) : process.argv.includes('--live');
assert(
  !live || replay || process.env.RUN_LIVE_LLM === '1',
  'Live comparisons require RUN_LIVE_LLM=1 and --live',
);
const config = loadConfig();
assert(
  !live || config.LLM_PROVIDER === 'openai',
  'This controlled comparison uses the configured OpenAI model',
);
const policy = invoicePolicy(config),
  provider = new OpenAiInvoiceProvider(config.LLM_API_KEY);
const out = `test-results/extraction-optimization/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(out, { recursive: true });
const normalize = (value: string | null | undefined) => {
  if (value == null) return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return new Decimal(value).toFixed();
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
};
const makePages = (doc: (typeof dataset.documents)[number], index: number): Atom[][] =>
  doc.pages.map((rows, page) => {
    const expanded = rows.flatMap((row) =>
      row === '[PAD]'
        ? Array.from(
            { length: 14 },
            (_, i) =>
              `Non-financial packing note ${i}: ` +
              'Keep cartons upright and protect the contents during transport. '.repeat(7),
          )
        : [row],
    );
    return expanded.map((text, n) => ({
      id: `fixture-${index}-p${page}-a${n}`,
      artifactId: `00000000-0000-4000-8000-${String(index * 100 + page + 1).padStart(12, '0')}`,
      text,
      locator: { page: page + 1, box: [0, n / 100, 1, (n + 1) / 100] },
      contextOnly: false,
      warnings: [],
    }));
  });
const quality = (
  doc: (typeof dataset.documents)[number],
  predicted: InvoiceFragment[],
  failed: boolean,
) => {
  let fields = 0,
    correct = 0,
    missing = 0,
    missingCorrect = 0,
    unsupported = 0,
    populated = 0;
  let expectedLines = 0,
    predictedLines = 0,
    matchedLines = 0,
    candidateChecks = 0,
    candidatesCorrect = 0;
  const used = new Set<number>();
  for (const gold of doc.expected) {
    const matchIndex = predicted.findIndex(
      (invoice, i) =>
        !used.has(i) &&
        invoice.documentType === gold.documentType &&
        normalize(invoice.fields.invoiceNumber.normalized) ===
          normalize(gold.fields.invoiceNumber) &&
        normalize(invoice.fields.supplierName.normalized) === normalize(gold.fields.supplierName),
    );
    const match = matchIndex >= 0 ? predicted[matchIndex] : undefined;
    if (matchIndex >= 0) used.add(matchIndex);
    for (const key of invoiceHeaderKeys) {
      fields++;
      const expected = gold.fields[key] ?? null,
        field = match?.fields[key];
      const unavailable = expected === null;
      if (unavailable) missing++;
      const valid =
        !!match &&
        normalize(field?.normalized) === normalize(expected) &&
        (!unavailable ||
          (gold.ambiguousFields?.includes(key)
            ? field?.unavailableReason === 'ambiguous'
            : field?.unavailableReason === 'missing'));
      if (valid) {
        correct++;
        if (unavailable) missingCorrect++;
      }
      if (field?.normalized != null) {
        populated++;
        if (unavailable) unsupported++;
      }
    }
    if (gold.totalCandidates) {
      candidateChecks++;
      const actual = match?.fields.total.candidates.map((c) => normalize(c.normalized)).sort();
      if (JSON.stringify(actual) === JSON.stringify(gold.totalCandidates.map(normalize).sort()))
        candidatesCorrect++;
    }
    expectedLines += gold.lines.length;
    const lines = match?.lineItems ?? [];
    predictedLines += lines.length;
    const matched = new Set<number>();
    for (const line of gold.lines) {
      const index = lines.findIndex(
        (item, i) =>
          !matched.has(i) &&
          Object.entries(line).every(
            ([key, expected]) =>
              normalize(item.fields[key as keyof typeof item.fields]?.normalized) ===
              normalize(expected),
          ),
      );
      if (index >= 0) {
        matched.add(index);
        matchedLines++;
      }
    }
  }
  for (const [i, invoice] of predicted.entries())
    if (!used.has(i)) {
      predictedLines += invoice.lineItems.length;
      for (const field of Object.values(invoice.fields))
        if (field.normalized !== null) {
          populated++;
          unsupported++;
        }
    }
  const precision = predictedLines ? matchedLines / predictedLines : expectedLines ? 0 : 1;
  const recall = expectedLines ? matchedLines / expectedLines : 1;
  return {
    fields,
    correct,
    missing,
    missingCorrect,
    unsupported,
    populated,
    expectedInvoices: doc.expected.length,
    predictedInvoices: predicted.length,
    matchedInvoices: used.size,
    documentOutcome: failed ? (predicted.length ? 'partially_succeeded' : 'failed') : 'succeeded',
    expectedLines,
    predictedLines,
    matchedLines,
    linePrecision: precision,
    lineRecall: recall,
    lineF1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    candidateChecks,
    candidatesCorrect,
  };
};
type DocumentMeasurement = {
  id: string;
  chunks: number;
  overlapAtoms: number;
  packingMs: number;
  errors: string[];
  callDurationsMs: number[];
  quality: ReturnType<typeof quality> | null;
};
type TrialMeasurement = {
  name: string;
  version: string;
  bytes: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  documents: DocumentMeasurement[];
};
const trials: TrialMeasurement[] = [];
for (const profile of [
  { name: 'before', version: 'legacy-v1', bytes: 6000 },
  { name: 'after', version: 'bounded-v2', bytes: 24000 },
]) {
  if (replay) {
    const prior = replay.trials.find((trial: { name: string }) => trial.name === profile.name);
    const documents = [];
    for (const doc of dataset.documents) {
      const saved = JSON.parse(
        await readFile(`${replayPath}/${profile.name}-${doc.id}.json`, 'utf8'),
      );
      const result = { ...saved, quality: quality(doc, saved.predicted, saved.errors.length > 0) };
      await writeFile(`${out}/${profile.name}-${doc.id}.json`, JSON.stringify(result, null, 2));
      const { predicted: _predicted, ...summary } = result;
      void _predicted;
      documents.push(summary);
    }
    trials.push({ ...prior, documents });
    continue;
  }
  const documents = [],
    start = performance.now();
  let calls = 0,
    inputTokens = 0,
    outputTokens = 0;
  for (const [index, doc] of dataset.documents.entries()) {
    const fragments: { invoice: InvoiceFragment; unitOrdinal: number }[] = [];
    const pages = makePages(doc, index),
      errors: string[] = [],
      durations: number[] = [];
    let previous: Atom[] = [],
      chunks = 0,
      overlapAtoms = 0,
      packingMs = 0;
    for (const [page, atoms] of pages.entries()) {
      const packedAt = performance.now();
      const inputs = chunkAtoms(atoms, previous, profile.bytes, profile.version as ChunkingVersion);
      packingMs += performance.now() - packedAt;
      previous = atoms;
      chunks += inputs.length;
      overlapAtoms += inputs.flatMap((input) => input.atoms.filter((a) => a.contextOnly)).length;
      if (live)
        for (const input of inputs) {
          const calledAt = performance.now();
          calls++;
          try {
            const result = await provider.extract(
              input,
              {
                ...policy,
                maxInputBytes: profile.bytes,
                chunkingVersion: profile.version as ChunkingVersion,
                maxOutputTokens: 8192,
                maxAttempts: 1,
              },
              AbortSignal.timeout(config.LLM_TIMEOUT_MS),
            );
            inputTokens += result.usage?.inputTokens ?? 0;
            outputTokens += result.usage?.outputTokens ?? 0;
            const output = validateInvoiceOutput(result.output, input);
            fragments.push(...output.invoices.map((invoice) => ({ invoice, unitOrdinal: page })));
          } catch (error) {
            errors.push(error instanceof Error ? error.message : 'UNKNOWN');
          }
          durations.push(performance.now() - calledAt);
        }
    }
    const predicted = groupFragments(fragments);
    const result = {
      id: doc.id,
      chunks,
      overlapAtoms,
      packingMs,
      errors,
      callDurationsMs: durations,
      quality: live ? quality(doc, predicted, errors.length > 0) : null,
    };
    documents.push(result);
    await writeFile(
      `${out}/${profile.name}-${doc.id}.json`,
      JSON.stringify({ ...result, predicted }, null, 2),
    );
  }
  trials.push({
    ...profile,
    calls,
    inputTokens,
    outputTokens,
    durationMs: performance.now() - start,
    documents,
  });
}
const report = {
  at: new Date().toISOString(),
  executionAt: replay?.executionAt ?? replay?.at ?? new Date().toISOString(),
  rescoredFrom: replayPath ?? null,
  newProviderCalls: replay ? 0 : trials.reduce((n, trial) => n + trial.calls, 0),
  live,
  model: replay?.model ?? config.LLM_MODEL,
  datasetSha256: digest(dataset),
  datasetSize: {
    documents: dataset.documents.length,
    pages: dataset.documents.reduce((n, d) => n + d.pages.length, 0),
    invoices: dataset.documents.reduce((n, d) => n + d.expected.length, 0),
  },
  provenance: dataset.provenance,
  promptHash: replay?.promptHash ?? invoiceContract(policy).promptHash,
  schemaHash: replay?.schemaHash ?? invoiceContract(policy).schemaHash,
  node: process.version,
  hardware: {
    platform: os.platform(),
    arch: os.arch(),
    cpu: os.cpus()[0]?.model,
    logicalCpus: os.cpus().length,
    memoryBytes: os.totalmem(),
  },
  configuration: replay?.configuration ?? {
    concurrency: 1,
    maxOutputTokens: 8192,
    retries: 0,
    reasoningEffort: policy.reasoningEffort,
    spendingLimitsEnabled: policy.spendingLimitsEnabled,
  },
  matchingPolicy:
    'Exact normalized identifiers and supplier, one-to-one invoices; exact per-field normalized strings/decimals; lines match all labelled fields. Validated partial predictions are retained; missing predictions count incorrect. No failed documents are excluded. Unsupported/populated counters concern header values.',
  limitations:
    'Synthetic development-only small dataset, one sequential before/after pass; not calibrated accuracy, held-out evaluation, service throughput or production capacity. Provider billing is not verified.',
  trials,
};
await writeFile(`${out}/results.json`, JSON.stringify(report, null, 2));
const rows = trials.map(
  (t) =>
    `| ${t.name} | ${t.documents.reduce((n, d) => n + d.chunks, 0)} | ${t.calls} | ${(t.durationMs / 1000).toFixed(2)} | ${t.inputTokens} | ${t.outputTokens} | ${t.documents.map((d) => (d.quality ? `${d.quality.correct}/${d.quality.fields}` : 'not run')).join(', ')} |`,
);
await writeFile(
  `${out}/report.md`,
  `# Extraction chunk comparison\n\n${dataset.provenance}\n\nModel: ${config.LLM_MODEL}; live=${live}.\n\n| Profile | Chunks | Calls | Seconds | Input tokens | Output tokens | Header accuracy by document |\n|---|---:|---:|---:|---:|---:|---|\n${rows.join('\n')}\n\n${report.limitations}\n`,
);
console.log(`Chunk comparison recorded: ${out}/results.json`);
if (
  live &&
  trials
    .find((t) => t.name === 'after')
    ?.documents.some(
      (d) =>
        d.errors.length ||
        !d.quality ||
        d.quality.correct !== d.quality.fields ||
        d.quality.matchedInvoices !== d.quality.expectedInvoices ||
        d.quality.lineF1 !== 1 ||
        d.quality.candidatesCorrect !== d.quality.candidateChecks,
    )
)
  process.exitCode = 1;
