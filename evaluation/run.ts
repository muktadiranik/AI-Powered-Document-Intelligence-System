import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { cpus, totalmem, platform, release } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { loadConfig } from '@docintel/business';
import {
  batchViewSchema,
  intermediateSchema,
  processingJobViewSchema,
  unitListSchema,
  publicAttemptSchema,
  pagedSchema,
} from '@docintel/contracts';
import type { Intermediate } from '@docintel/contracts';
import { testToken } from '../scripts/test-helpers.js';
import { loadDataset, sourcePath, sha256 } from './dataset.js';
import { datasetSchema, predictionSchema } from './schema.js';
import type { Predictions } from './schema.js';
import { scoreExtraction, ocrScore, ratio, quantile } from './metrics.js';
import { evaluateRules } from './rules.js';
const execute = promisify(execFile);
const args = process.argv.slice(2),
  option = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
  };
const datasetPath = option('--dataset', 'evaluation/datasets/synthetic-v1.json');
const split = z.enum(['development', 'held_out']).parse(option('--split', 'development'));
if (split === 'held_out' && !args.includes('--allow-held-out'))
  throw Error(
    'Held-out runs require --allow-held-out; do not tune prompts or thresholds using this split',
  );
const loaded = await loadDataset(datasetPath),
  dataset = {
    ...loaded.dataset,
    documents: loaded.dataset.documents.filter((d) => d.split === split),
  };
if (!dataset.documents.length) throw Error('Requested split is empty');
let predictions: Predictions | null = null;
if (args.includes('--predictions')) {
  predictions = predictionSchema.parse(
    JSON.parse(await readFile(option('--predictions', ''), 'utf8')),
  );
  if (predictions.datasetSha256 !== loaded.digest)
    throw Error('Predictions refer to another dataset revision');
  const ids = new Set<string>();
  for (const d of predictions.documents) {
    if (ids.has(d.id) || !loaded.dataset.documents.some((s) => s.id === d.id))
      throw Error('Duplicate or unknown prediction document');
    ids.add(d.id);
  }
}
const at = new Date().toISOString(),
  runId = `${at.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`,
  out = `${option('--output', 'test-results/evaluation')}/${runId}`;
await mkdir(out, { recursive: true });
await writeFile(
  `${out}/dataset.schema.json`,
  JSON.stringify(z.toJSONSchema(datasetSchema), null, 2),
);
await writeFile(
  `${out}/predictions.schema.json`,
  JSON.stringify(z.toJSONSchema(predictionSchema), null, 2),
);
const config = loadConfig(),
  base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
const timedJobSchema = processingJobViewSchema.extend({
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  options: z.record(z.string(), z.unknown()).optional(),
});
async function api(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, 'reviewer')}`,
      'content-type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw Error(`API ${path.split('?')[0]} returned ${response.status}`);
  return response.json() as Promise<unknown>;
}
const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'idempotency-key': randomUUID() },
  body: JSON.stringify(body),
});
type Observation = {
  id: string;
  status: string;
  error: string | null;
  documentId: string | null;
  jobId: string | null;
  units: number;
  failedUnits: number;
  elapsedMs: number;
  queueWaitingMs: number | null;
  processingWallMs: number | null;
  attemptExecutionMs: number;
  ocr: {
    unit: string;
    method: string;
    cer: ReturnType<typeof ratio>;
    wer: ReturnType<typeof ratio>;
  }[];
  engines: unknown[];
  warnings: string[];
};
const observations: Observation[] = [];
const memorySamples: Record<string, number>[] = [];
let sampling = true,
  memoryError: string | null = null;
function bytes(value: string) {
  const m = /^([\d.]+)\s*([KMGT]?i?B)/.exec(value);
  if (!m) return 0;
  const units: Record<string, number> = {
    B: 1,
    kB: 1000,
    KB: 1000,
    MB: 1e6,
    GB: 1e9,
    KiB: 1024,
    MiB: 1048576,
    GiB: 1073741824,
  };
  return Number(m[1]) * (units[m[2]!] ?? 1);
}
const sampler = (async () => {
  let ids: string[];
  try {
    const r = await execute(
      'docker',
      ['compose', 'ps', '-q', 'api', 'worker', 'document-processor'],
      { timeout: 15000 },
    );
    ids = r.stdout.trim().split(/\s+/).filter(Boolean);
    if (!ids.length) throw Error('No processing containers running');
  } catch {
    memoryError = 'Docker processing containers unavailable';
    return;
  }
  while (sampling) {
    try {
      const r = await execute(
        'docker',
        ['stats', '--no-stream', '--format', '{{json .}}', ...ids],
        { timeout: 15000, maxBuffer: 100000 },
      );
      const point: Record<string, number> = {};
      for (const line of r.stdout.trim().split('\n')) {
        const s = JSON.parse(line) as { Name: string; MemUsage: string };
        point[s.Name] = bytes(s.MemUsage.split('/')[0]!);
      }
      memorySamples.push(point);
    } catch {
      memoryError = 'Docker memory sampling unavailable';
      break;
    }
    if (sampling) await delay(1000);
  }
})();
const started = performance.now();
let serviceAvailable = true;
try {
  await api('/me');
} catch {
  serviceAvailable = false;
}
try {
  for (const label of dataset.documents) {
    const begin = performance.now();
    const row: Observation = {
      id: label.id,
      status: 'failed',
      error: null,
      documentId: null,
      jobId: null,
      units: 0,
      failedUnits: 0,
      elapsedMs: 0,
      queueWaitingMs: null,
      processingWallMs: null,
      attemptExecutionMs: 0,
      ocr: [],
      engines: [],
      warnings: [],
    };
    if (!serviceAvailable) {
      row.status = 'not_run';
      row.error = 'Express API/authentication unavailable';
      observations.push(row);
      continue;
    }
    try {
      const source = await readFile(sourcePath(process.cwd(), label.path));
      const batch = batchViewSchema.parse(
        await api(
          '/upload-batches',
          post({
            files: [
              {
                clientId: randomUUID(),
                name: `Demo evaluation ${runId} ${label.id}.${label.format === 'jpeg' ? 'jpg' : label.format}`,
                byteLength: source.length,
              },
            ],
          }),
        ),
      );
      const doc = batch.files[0]!;
      row.documentId = doc.id;
      const stored = processingJobViewSchema.partial().safeParse(
        await api(`/documents/${doc.id}/content`, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream' },
          body: new Uint8Array(source),
        }),
      );
      void stored;
      const current = z
        .object({ currentJobId: z.uuid().nullable() })
        .parse(await api(`/documents/${doc.id}`));
      if (!current.currentJobId) throw Error('Upload returned no processing job');
      row.jobId = current.currentJobId;
      const deadline = performance.now() + 180000;
      let job = timedJobSchema.parse(await api(`/jobs/${row.jobId}`));
      while (['queued', 'running'].includes(job.status) && performance.now() < deadline) {
        await delay(250);
        job = timedJobSchema.parse(await api(`/jobs/${row.jobId}`));
      }
      row.status = job.status;
      if (['queued', 'running'].includes(job.status)) {
        row.status = 'failed';
        row.error = 'Evaluation wait deadline exceeded; server job retained';
      } else row.error = job.errorCode;
      const irs: Intermediate[] = [];
      let after: string | null = null;
      do {
        const page = unitListSchema.parse(
          await api(`/jobs/${row.jobId}/units${after ? `?after=${after}` : ''}`),
        );
        for (const u of page.items) {
          if (u.stage === 'process') {
            row.units++;
            if (u.status !== 'succeeded') row.failedUnits++;
          }
          for (const a of u.artifact_unit.filter((a) => a.kind === 'normalized'))
            irs.push(intermediateSchema.parse(await api(`/artifacts/${a.id}`)));
        }
        after = page.nextCursor;
      } while (after);
      const attempts: z.infer<typeof publicAttemptSchema>[] = [];
      after = null;
      do {
        const page = pagedSchema(publicAttemptSchema).parse(
          await api(`/jobs/${row.jobId}/attempts?limit=100${after ? `&after=${after}` : ''}`),
        );
        attempts.push(...page.items);
        after = page.nextCursor;
      } while (after);
      const earliest = attempts.length
        ? Math.min(...attempts.map((a) => Date.parse(a.startedAt)))
        : null;
      const dates = z
        .object({ createdAt: z.string(), finishedAt: z.string().nullable() })
        .parse(job);
      row.queueWaitingMs =
        earliest === null ? null : Math.max(0, earliest - Date.parse(dates.createdAt));
      row.processingWallMs =
        earliest === null || dates.finishedAt === null
          ? null
          : Math.max(0, Date.parse(dates.finishedAt) - earliest);
      row.attemptExecutionMs = attempts.reduce(
        (sum, a) =>
          sum +
          (a.finishedAt ? Math.max(0, Date.parse(a.finishedAt) - Date.parse(a.startedAt)) : 0),
        0,
      );
      row.engines = irs.flatMap((ir) => ir.engines);
      row.warnings = irs.flatMap((ir) => ir.warnings);
      for (const transcript of label.transcripts) {
        const ir = irs.find(
          (v) =>
            transcript.unit === (v.page ? `page:${v.page}` : v.frame ? `frame:${v.frame}` : ''),
        );
        row.ocr.push({
          unit: transcript.unit,
          method: ir?.textBlocks.some((b) => b.method === 'ocr')
            ? 'actual_ocr'
            : ir
              ? 'digital_or_blank'
              : 'unit_failed',
          ...ocrScore(transcript.text, ir?.text ?? ''),
        });
      }
      await writeFile(
        `${out}/${label.id}.observations.json`,
        JSON.stringify(
          { labelId: label.id, documentId: doc.id, job, attempts, intermediates: irs },
          null,
          2,
        ),
      );
    } catch (e) {
      row.error = e instanceof Error ? e.message : 'Evaluation execution failed';
      row.status = 'failed';
      for (const t of label.transcripts)
        if (!row.ocr.some((o) => o.unit === t.unit))
          row.ocr.push({ unit: t.unit, method: 'unit_failed', ...ocrScore(t.text, '') });
    }
    row.elapsedMs = performance.now() - begin;
    observations.push(row);
  }
} finally {
  sampling = false;
  await sampler;
}
const elapsedMs = performance.now() - started;
const attempted = observations.filter((o) => o.status !== 'not_run');
const processing = attempted.map((o) => o.processingWallMs).filter((v): v is number => v !== null),
  queue = attempted.map((o) => o.queueWaitingMs).filter((v): v is number => v !== null);
const timing = (values: number[]) => ({
  observations: values.length,
  p50Ms: quantile(values, 0.5),
  p95Ms: quantile(values, 0.95),
});
const outcomes = (rows: Observation[]) => ({
  documents: rows.length,
  attempted: rows.filter((o) => o.status !== 'not_run').length,
  fullSuccess: ratio(
    rows.filter((o) => o.status === 'succeeded').length,
    rows.filter((o) => o.status !== 'not_run').length,
  ),
  partialSuccess: ratio(
    rows.filter((o) => o.status === 'partially_succeeded').length,
    rows.filter((o) => o.status !== 'not_run').length,
  ),
  failure: ratio(
    rows.filter((o) => o.status === 'failed').length,
    rows.filter((o) => o.status !== 'not_run').length,
  ),
});
const strata: Record<string, ReturnType<typeof outcomes>> = {};
for (const key of ['format', 'quality', 'category'] as const)
  for (const v of new Set(dataset.documents.map((d) => d[key])))
    strata[`${key}:${v}`] = outcomes(
      observations.filter((o) => dataset.documents.find((d) => d.id === o.id)?.[key] === v),
    );
const ocr = observations.flatMap((o) => o.ocr);
const peak: Record<string, number> = {};
for (const point of memorySamples)
  for (const [name, n] of Object.entries(point)) peak[name] = Math.max(peak[name] ?? 0, n);
let versions: unknown = { status: 'not_run', reason: 'Processor version capture unavailable' };
let resourceLimits: unknown = {
  status: 'not_run',
  reason: 'Container resource configuration unavailable',
};
try {
  const ids = (
    await execute('docker', ['compose', 'ps', '-q', 'api', 'worker', 'document-processor'], {
      timeout: 15000,
    })
  ).stdout
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (ids.length) {
    const r = await execute(
      'docker',
      [
        'inspect',
        '--format',
        '{"name":{{json .Name}},"imageId":{{json .Image}},"memoryBytes":{{.HostConfig.Memory}},"nanoCpus":{{.HostConfig.NanoCpus}},"pidsLimit":{{json .HostConfig.PidsLimit}}}',
        ...ids,
      ],
      { timeout: 15000 },
    );
    resourceLimits = r.stdout
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
  }
} catch {
  /* Never infer container limits from host RAM. */
}
try {
  const v = await execute(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'document-processor',
      'python',
      '-c',
      "import json,platform,importlib.metadata as m,subprocess,glob,hashlib,pathlib; print(json.dumps({'python':platform.python_version(),'packages':{k:m.version(k) for k in ['pandas','openpyxl','xlrd','pillow','pdfplumber','pypdfium2','fastapi']},'ocr':subprocess.run(['tesseract','--version'],capture_output=True,text=True).stdout.splitlines()[0],'ocrTrainedDataSha256':{pathlib.Path(p).name:hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest() for p in glob.glob('/usr/share/tesseract-ocr/*/tessdata/*.traineddata')}}))",
    ],
    { timeout: 15000 },
  );
  versions = JSON.parse(v.stdout);
} catch {
  /* Recorded as not run, never inferred. */
}
const rules = await evaluateRules();
const report = {
  schemaVersion: 'evaluation-report-1.0',
  runId,
  startedAt: at,
  finishedAt: new Date().toISOString(),
  command: ['node', '--import', 'tsx', 'evaluation/run.ts', ...args],
  dataset: {
    id: dataset.id,
    version: dataset.version,
    sha256: loaded.digest,
    split,
    documents: dataset.documents.length,
    invoiceLabels: dataset.documents.reduce((n, d) => n + d.invoices.length, 0),
    annotationCompleteDocuments: dataset.documents.filter((d) => d.annotationComplete).length,
    provenanceKinds: [...new Set(dataset.documents.map((d) => d.provenance.kind))],
    independentlyReviewedDocuments: dataset.documents.filter(
      (d) => d.provenance.reviewedBy.length > 0,
    ).length,
  },
  environment: {
    os: platform(),
    release: release(),
    cpu: cpus()[0]?.model ?? 'unknown',
    logicalCpus: cpus().length,
    hostRamBytes: totalmem(),
    node: process.version,
    lockfileSha256: sha256(await readFile('package-lock.json')),
    pythonLockSha256: sha256(await readFile('services/document-processor/uv.lock')),
    processor: versions,
    containerResourceLimits: resourceLimits,
    configuration: {
      concurrency: 1,
      pollMs: 250,
      documentWaitTimeoutMs: 180000,
      apiOrigin: base,
      providers: { llm: config.LLM_PROVIDER, embedding: config.EMBEDDING_PROVIDER },
    },
  },
  processing: {
    scope:
      'Document normalization jobs only; a completed warning-only/unreadable unit is not successful financial extraction',
    status: serviceAvailable ? 'measured' : 'not_run',
    elapsedMs,
    outcomes: outcomes(observations),
    strata,
    expectedOutcomes: ratio(
      observations.filter(
        (o) => dataset.documents.find((d) => d.id === o.id)?.expectedStatus === o.status,
      ).length,
      attempted.length,
    ),
    queueWaiting: timing(queue),
    processingWall: timing(processing),
    endToEnd: timing(attempted.map((o) => o.elapsedMs)),
    attemptExecution: timing(attempted.map((o) => o.attemptExecutionMs)),
    throughput: {
      attemptedDocumentsPerSecond: attempted.length / (elapsedMs / 1000),
      succeededDocumentsPerSecond:
        attempted.filter((o) => o.status === 'succeeded').length / (elapsedMs / 1000),
      scope:
        'small serial synthetic workload, includes upload/polling and both expected rejections; not a 1000-page benchmark',
    },
    memory: {
      status: memorySamples.length ? 'measured' : 'not_run',
      samples: memorySamples.length,
      observations: memorySamples,
      sampledPeakContainerBytes: peak,
      reason: memoryError,
      caveat:
        'Docker stats container samples; one-second pause after each command, plus variable command latency. Rounded CLI units; lower bound on true peak; includes unrelated background work; not process RSS or isolated system peak',
    },
    ocr: {
      transcripts: ocr.length,
      actualOcrUnits: ocr.filter((v) => v.method === 'actual_ocr').length,
      cer: ratio(
        ocr.reduce((n, v) => n + v.cer.numerator, 0),
        ocr.reduce((n, v) => n + v.cer.denominator, 0),
      ),
      wer: ratio(
        ocr.reduce((n, v) => n + v.wer.numerator, 0),
        ocr.reduce((n, v) => n + v.wer.denominator, 0),
      ),
    },
    documents: observations,
  },
  extraction: scoreExtraction(dataset, predictions),
  provider: predictions?.provider ?? {
    status: 'not_run',
    reason:
      'No model predictions supplied; live LLM calls require a separately authorized provider run',
  },
  usage: predictions ? predictions.documents.map((d) => ({ id: d.id, usage: d.usage })) : null,
  deterministicRules: rules,
  representativeBusinessEvaluation: {
    status: 'not_run',
    reason: 'No independently adjudicated representative business dataset supplied',
  },
};
await writeFile(`${out}/results.json`, JSON.stringify(report, null, 2));
const pct = (v: ReturnType<typeof ratio>) =>
  v.value === null
    ? 'not run / no denominator'
    : `${(100 * v.value).toFixed(2)}% (${v.numerator}/${v.denominator})`;
const lines = [
  `# Evaluation ${runId}`,
  '',
  `Synthetic diagnostic dataset ${dataset.version}; split **${split}**, ${dataset.documents.length} documents. No representative business-data accuracy claim.`,
  '',
  `Started ${at}; finished ${report.finishedAt}. Full configuration, versions, hardware, source checksums and per-document failures are in results.json.`,
  '',
  '## Processing',
  '',
  `- Full success: ${pct(report.processing.outcomes.fullSuccess)}`,
  `- Partial success: ${pct(report.processing.outcomes.partialSuccess)}`,
  `- Failure: ${pct(report.processing.outcomes.failure)}`,
  `- Expected outcome agreement: ${pct(report.processing.expectedOutcomes)}`,
  `- Queue p50/p95: ${report.processing.queueWaiting.p50Ms} / ${report.processing.queueWaiting.p95Ms} ms (${queue.length} timed jobs).`,
  `- Processing wall p50/p95: ${report.processing.processingWall.p50Ms} / ${report.processing.processingWall.p95Ms} ms (${processing.length} timed jobs).`,
  `- End-to-end p50/p95: ${report.processing.endToEnd.p50Ms} / ${report.processing.endToEnd.p95Ms} ms (${attempted.length} attempted documents).`,
  `- Attempted / succeeded throughput: ${report.processing.throughput.attemptedDocumentsPerSecond.toFixed(4)} / ${report.processing.throughput.succeededDocumentsPerSecond.toFixed(4)} documents/second. ${report.processing.throughput.scope}`,
  `- OCR CER: ${pct(report.processing.ocr.cer)}; WER: ${pct(report.processing.ocr.wer)}.`,
  `- Sampled container memory peaks: ${JSON.stringify(peak)}; samples ${memorySamples.length}. ${report.processing.memory.caveat}`,
  '',
  '## Extraction',
  '',
  predictions
    ? `Predictions from ${predictions.provider.name}/${predictions.provider.model}; includes failed/missing prediction rows in gold denominators.`
    : 'Not run: no model predictions supplied. Parser text was not represented as invoice extraction.',
  '',
  '| Field | Accuracy |',
  '|---|---|',
  ...Object.entries(report.extraction.overall.fields).map(([k, v]) => `| ${k} | ${pct(v)} |`),
  '',
  `Missing-value accuracy: ${pct(report.extraction.overall.missingValueAccuracy)}. Unsupported-value rate: ${pct(report.extraction.overall.unsupportedValueRate)}.`,
  `Line precision/recall/F1: ${JSON.stringify(report.extraction.overall.lineItems) ?? 'not run'}.`,
  `Invoice boundary precision/recall/F1: ${JSON.stringify(report.extraction.overall.invoiceBoundaries) ?? 'not run'}.`,
  `Provider and versions: ${JSON.stringify(report.provider)}. Usage/cost observations: ${JSON.stringify(report.usage) ?? 'not run'}. Billed cost is not inferred from token estimates.`,
  '',
  '## Deterministic rules',
  '',
  `- Validation exact outcomes: ${pct(rules.validation.exactOutcomeAccuracy)}.`,
  `- Validation detection: ${JSON.stringify(rules.validation.detection)}.`,
  `- Reconciliation pair precision/recall: ${JSON.stringify(rules.reconciliation.pairLinks)}.`,
  `- Duplicate detection: ${JSON.stringify(rules.duplicates.detection)}.`,
  `- Reconciliation verified equality: ${JSON.stringify(rules.reconciliation.verifiedEquality)}.`,
  `- Reconciliation mismatch detection: ${JSON.stringify(rules.reconciliation.mismatchDetection)}.`,
  `- Ambiguous result rate: ${pct(rules.reconciliation.ambiguousMatchRate)}.`,
  '',
  '## Document observations',
  '',
  '| ID | Format / quality | Status | Queue ms | Processing ms | Error |',
  '|---|---|---|---|---|---|',
  ...observations.map((o) => {
    const d = dataset.documents.find((d) => d.id === o.id)!;
    return `| ${o.id} | ${d.format} / ${d.quality} | ${o.status} | ${o.queueWaitingMs ?? 'not available'} | ${o.processingWallMs ?? 'not available'} | ${(o.error ?? '').replaceAll('|', '/')} |`;
  }),
  '',
  '## Breakdowns',
  '',
  '| Stratum | Documents | Full / partial / failure | Extraction |',
  '|---|---|---|---|',
  ...Object.entries(strata).map(
    ([key, v]) =>
      `| ${key} | ${v.documents} | ${pct(v.fullSuccess)} / ${pct(v.partialSuccess)} / ${pct(v.failure)} | ${report.extraction.strata[key]?.status ?? 'not run'} |`,
  ),
  '',
  'Per-field denominators and scores for every stratum, per-source OCR edit counts, timings and unit failures are retained in results.json.',
  '',
  '## Not run / limitations',
  '',
  report.representativeBusinessEvaluation.reason,
  'Live provider quality, billed costs and 1,000-page performance are not established by this run. See docs/testing-and-evaluation.md for denominators and matching policies.',
];
await writeFile(`${out}/report.md`, lines.join('\n') + '\n');
console.log(
  JSON.stringify(
    {
      report: out,
      documents: dataset.documents.length,
      processing: report.processing.outcomes,
      ocr: report.processing.ocr,
      extraction: report.extraction.overall.status,
    },
    null,
    2,
  ),
);
if (
  attempted.some((o) => o.status !== dataset.documents.find((d) => d.id === o.id)?.expectedStatus)
)
  process.exitCode = 1;
if (!attempted.length) process.exitCode = 2;
