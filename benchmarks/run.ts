import 'dotenv/config';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { cpus, platform, release, totalmem } from 'node:os';
import { resolve, basename } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Queue } from 'bullmq';
import { Decimal } from 'decimal.js';
import { ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { createDatabase, createRedis, createStorage, loadConfig } from '@docintel/business';
import {
  batchViewSchema,
  LOCAL_ORGANIZATION_ID,
  PROCESSING_QUEUE_NAME,
  processingJobViewSchema,
} from '@docintel/contracts';
import { testToken } from '../scripts/test-helpers.js';
import { syntheticPdf } from '../scripts/pdf-fixture.js';
import { cgroupProbe, latency, parseCgroup, peakOverlap, progressConsistent } from './metrics.js';

// Local destructive fault injection is opt-in; ordinary runs never remove volumes or records.
const execute = promisify(execFile),
  args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  if (i >= 0 && (!args[i + 1] || args[i + 1]!.startsWith('--')))
    throw Error(`Missing ${name} value`);
  return i < 0 ? fallback : args[i + 1]!;
};
const mode = z.enum(['safe', 'full']).parse(option('--mode', 'safe'));
const scenario = z
  .enum(['all', 'sweep', 'digital', 'scan', 'mixed', 'batch', 'resilience', 'limits'])
  .parse(option('--scenario', 'all'));
const uploads = z.coerce.number().int().min(1).max(4).parse(option('--uploads', '2'));
const workers = z.coerce.number().int().min(1).max(8).parse(option('--workers', '2'));
const slots = z.coerce.number().int().min(1).max(2).parse(option('--processor-slots', '2'));
const pages = z.coerce.number().int().min(1).max(1000).parse(option('--digital-pages', '1000'));
const ocrPages = z.coerce
  .number()
  .int()
  .min(1)
  .max(mode === 'safe' ? 32 : 1000)
  .parse(option('--ocr-pages', mode === 'safe' ? '8' : '1000'));
const deadlineMs =
  z.coerce.number().positive().max(360).parse(option('--timeout-minutes', '60')) * 60000;
const live = args.includes('--allow-live-llm');
const config = loadConfig();
assert.equal(config.AUTH_MODE, 'local', 'Benchmark uses seeded local identities only');
assert.ok(
  process.env['MIGRATION_DATABASE_URL'],
  'Local owner DSN is required for read-only metrics',
);
if (live) {
  assert.equal(mode, 'full', 'Paid provider calls require --mode full --allow-live-llm');
  assert.equal(config.LLM_PROVIDER, 'openai');
  assert.ok(
    ['digital', 'scan', 'mixed'].includes(scenario),
    'Live mode requires one document workload (--scenario digital, scan or mixed), limiting this invocation to one extraction budget',
  );
  assert.ok(
    config.LLM_API_KEY &&
      (config.LLM_SPENDING_LIMITS_ENABLED === 'false' ||
        (Number(config.LLM_RUN_BUDGET_USD) > 0 && Number(config.LLM_DAILY_BUDGET_USD) > 0)) &&
      Number(config.LLM_INPUT_USD_PER_MILLION) > 0 &&
      Number(config.LLM_OUTPUT_USD_PER_MILLION) > 0,
    'Configure credentials, model, prices and positive budgets before explicit live mode',
  );
}
if (['all', 'resilience'].includes(scenario) && !args.includes('--allow-interruption'))
  throw Error(
    'Recovery test kills the local worker: pass --allow-interruption on an idle local stack',
  );
const out = resolve(
  option(
    '--output',
    `test-results/performance/${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`,
  ),
);
try {
  await stat(`${out}/report.json`);
  throw Error('Output contains a report; choose a fresh directory to preserve measurements');
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
}
await mkdir(`${out}/sources`, { recursive: true });
const db = createDatabase(process.env['MIGRATION_DATABASE_URL']),
  storage = createStorage(config);
const redis = createRedis(config.REDIS_URL, true),
  queue = new Queue(PROCESSING_QUEUE_NAME, { connection: redis });
const base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
const json = (value: unknown) =>
  JSON.stringify(
    value,
    (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
    2,
  );
const docker = async (...cmd: string[]) =>
  (await execute('docker', cmd, { timeout: 90000, maxBuffer: 2000000 })).stdout;
const compose = async (...cmd: string[]) => docker('compose', ...cmd);
const post = (reason: string): RequestInit => ({
  method: 'POST',
  headers: { 'idempotency-key': randomUUID() },
  body: JSON.stringify({ reason }),
});
async function request(path: string, init: RequestInit = {}, timeout = 120000) {
  return fetch(base + path, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, 'reviewer')}`,
      'content-type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(timeout),
  });
}
async function api(path: string, init: RequestInit = {}) {
  const res = await request(path, init),
    body: unknown = await res.json();
  if (!res.ok) throw Error(`API ${path}: ${res.status} ${json(body)}`);
  return body;
}
const jobView = async (id: string) => processingJobViewSchema.parse(await api(`/jobs/${id}`));
const terminal = (status: string) => !['queued', 'running'].includes(status);
const units = (jobId: string) =>
  db.db.processingUnit.findMany({
    where: { jobId },
    include: { processingAttempt_unit: true, artifact_unit: true },
    orderBy: { unitKey: 'asc' },
  });
type Case = {
  name: string;
  startedAt: string;
  finishedAt?: string;
  elapsedMs?: number;
  profile: Record<string, string>;
  jobs: string[];
  documents: string[];
  uploadResults: unknown[];
  checks: Record<string, unknown>;
  measurements?: unknown;
  error?: string;
};
const cases: Case[] = [];
const report: Record<string, unknown> = {
  schemaVersion: '1.0',
  startedAt: new Date().toISOString(),
  mode,
  scenario,
  synthetic: true,
  purpose: 'Stress and recovery; no representative accuracy or production daily capacity claim',
  command: ['npm run bench:run --', ...args].join(' '),
  host: {
    platform: platform(),
    release: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    ramBytes: totalmem(),
    node: process.version,
  },
  limits: {
    uploads,
    workers,
    processorSlots: slots,
    digitalPages: pages,
    ocrPages,
    timeoutMsPerCase: deadlineMs,
  },
  provider: {
    enabled: live,
    provider: live ? config.LLM_PROVIDER : 'disabled',
    model: live ? config.LLM_MODEL : null,
    runBudgetUsd: live ? config.LLM_RUN_BUDGET_USD : '0',
    dailyBudgetUsd: live ? config.LLM_DAILY_BUDGET_USD : '0',
    billedCost: null,
  },
  cases,
  notRun: live
    ? []
    : [
        'Live provider concurrency, token usage and spend: no credentialed calls; safe mode forcibly disables LLM and embeddings',
        ...(mode === 'safe'
          ? ['Full 1,000-page scanned and mixed OCR workloads: safe mode limits OCR pages per file']
          : []),
      ],
};
async function persist() {
  await writeFile(`${out}/report.json`, json(report));
  await writeFile(
    `${out}/report.md`,
    [
      '# Local performance measurements',
      '',
      `Started: ${String(report['startedAt'])}. Mode: ${mode}. Synthetic repeated-template stress inputs.`,
      'No extraction-accuracy claim. No extrapolation to production daily throughput.',
      '',
      '| Case | Wall seconds | Outcome |',
      '| --- | ---: | --- |',
      ...cases.map(
        (c) =>
          `| ${c.name} | ${c.elapsedMs ? (c.elapsedMs / 1000).toFixed(2) : 'running'} | ${c.error ? c.error.replaceAll('|', '/') : c.finishedAt ? 'completed; see checks' : 'running'} |`,
      ),
      '',
      'Exact stage, queue, service-memory/CPU, API latency, database and object-version measurements are in report.json. Raw samples are retained per case. Failed documents and injected failures are retained.',
      '',
      'Memory is sampled cgroup memory.current (includes file cache), a lower bound on the interval peak. memory.peak is container-lifetime high-water, including earlier work. CPU is cumulative cgroup CPU time divided by elapsed sample time (100% = one core). No host RSS estimate is substituted.',
      '',
      'Queue waiting is creation-to-first-claim for each unit; it includes scheduling backlog. Attempt work durations overlap and must not be summed as wall time. Database-size deltas are global and can include unrelated background activity. Object measurements enumerate only benchmark document prefixes, including historical versions.',
      '',
      `Not run: ${json(report['notRun'])}`,
      '',
    ].join('\n'),
  );
}
async function snapshot() {
  return db.db.$queryRaw<
    {
      databaseBytes: bigint;
      inserted: bigint;
      updated: bigint;
      deleted: bigint;
      blocksRead: bigint;
      blocksHit: bigint;
      tempBytes: bigint;
    }[]
  >`SELECT pg_database_size(current_database()) AS "databaseBytes", tup_inserted AS inserted, tup_updated AS updated, tup_deleted AS deleted, blks_read AS "blocksRead", blks_hit AS "blocksHit", temp_bytes AS "tempBytes" FROM pg_stat_database WHERE datname=current_database()`;
}
let profileChanged = false,
  restartNeeded = false;
async function profile(name: string, workerConcurrency: number) {
  const environment: Record<string, string> = {
    WORKER_CONCURRENCY: String(workerConcurrency),
    PROCESSOR_SLOTS: String(slots),
    MAX_SCHEDULED_UNITS: '4',
    MAX_IN_FLIGHT_PER_JOB: '2',
    MAX_CONCURRENT_UPLOADS: String(uploads),
    PROCESSOR_MEMORY_BYTES: slots > 1 ? '536870912' : '1073741824',
    LLM_PROVIDER: live ? 'openai' : 'disabled',
    LLM_GROQ_FREE_PLAN: 'false',
    EMBEDDING_PROVIDER: 'disabled',
    LOG_LEVEL: 'warn',
  };
  const path = `${out}/${name}.compose.json`;
  await writeFile(
    path,
    json({
      services: {
        api: { environment },
        worker: { environment },
        'document-processor': {
          environment: {
            PROCESSOR_CONCURRENCY: String(slots),
            PROCESSOR_MAX_UNIT_MEMORY_BYTES: environment['PROCESSOR_MEMORY_BYTES'],
            PROCESSOR_CACHE_BYTES: slots > 1 ? '134217728' : '536870912',
            PROCESSOR_MEMORY_BUDGET_BYTES: '1879048192',
          },
        },
      },
    }),
  );
  profileChanged = true;
  await docker(
    'compose',
    '-f',
    'compose.yaml',
    '-f',
    path,
    'up',
    '-d',
    '--no-deps',
    '--wait',
    '--wait-timeout',
    '120',
    'api',
    'worker',
    'document-processor',
  );
  return environment;
}
async function upload(c: Case, paths: string[]) {
  const files = await Promise.all(
    paths.map(async (path) => ({
      clientId: randomUUID(),
      name: basename(path),
      byteLength: (await stat(path)).size,
    })),
  );
  const batch = batchViewSchema.parse(
    await api('/upload-batches', {
      method: 'POST',
      headers: { 'idempotency-key': randomUUID() },
      body: JSON.stringify({ files }),
    }),
  );
  c.documents.push(...batch.files.map((f) => f.id));
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(uploads, paths.length) }, async () => {
      while (next < paths.length) {
        const i = next++,
          file = batch.files.find((f) => f.uploadClientId === files[i]!.clientId)!;
        const start = performance.now();
        // Fetch streams the file; only the small manifest is buffered.
        const init = {
          method: 'PUT',
          body: Readable.toWeb(createReadStream(paths[i]!)) as ReadableStream<Uint8Array>,
          headers: { 'content-type': 'application/octet-stream' },
          duplex: 'half',
        };
        const res = await request(`/documents/${file.id}/content`, init as RequestInit);
        const response: unknown = await res.json();
        c.uploadResults.push({
          file: files[i]!.name,
          documentId: file.id,
          status: res.status,
          elapsedMs: performance.now() - start,
          response,
        });
        assert.ok([200, 415, 422].includes(res.status), `Unexpected upload status ${res.status}`);
      }
    }),
  );
  const final = batchViewSchema.parse(await api(`/upload-batches/${batch.id}`));
  c.jobs.push(...final.files.flatMap((f) => (f.currentJobId ? [f.currentJobId] : [])));
  return final;
}
async function wait(c: Case, predicate?: (jobs: Awaited<ReturnType<typeof jobView>>[]) => boolean) {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    const jobs = await Promise.all(c.jobs.map(jobView));
    for (const job of jobs)
      assert.ok(progressConsistent(job.progress), `Inconsistent progress for ${job.id}`);
    await appendFile(
      `${out}/${c.name}.progress.jsonl`,
      JSON.stringify({
        at: new Date().toISOString(),
        jobs: jobs.map((j) => ({ id: j.id, status: j.status, progress: j.progress })),
      }) + '\n',
    );
    if (predicate ? predicate(jobs) : jobs.every((j) => terminal(j.status))) return jobs;
    await delay(1500);
  }
  throw Error(`Case timeout (${deadlineMs} ms); unfinished jobs cancelled, observations retained`);
}

async function measure(c: Case) {
  const at = performance.now(),
    before = await snapshot();
  const services = ['api', 'worker', 'document-processor', 'postgres', 'redis', 'minio'];
  const ids = Object.fromEntries(
    await Promise.all(services.map(async (s) => [s, (await compose('ps', '-q', s)).trim()])),
  );
  const probes: { ms: number; status: number; path: string }[] = [];
  const resources: {
    service: string;
    atMs: number;
    currentBytes: number;
    lifetimePeakBytes: number;
    cpuUsageUsec: number;
  }[] = [];
  const errors: string[] = [];
  let active = true;
  const sampler = (async () => {
    while (active) {
      const point = await Promise.all(
        services.map(async (service) => {
          try {
            const text = await docker('exec', ids[service]!, 'sh', '-c', cgroupProbe);
            const sample = { service, atMs: performance.now(), ...parseCgroup(text) };
            resources.push(sample);
            return sample;
          } catch {
            return { service, unavailable: true };
          }
        }),
      );
      await appendFile(
        `${out}/${c.name}.resources.jsonl`,
        JSON.stringify({ at: new Date().toISOString(), services: point }) + '\n',
      );
      if (active) await delay(3000);
    }
  })().catch((error: unknown) => {
    errors.push(String(error));
  });
  const probeLoop = (async () => {
    while (active) {
      for (const path of ['/documents?limit=1', ...(c.jobs.length ? [`/jobs/${c.jobs[0]}`] : [])]) {
        const start = performance.now();
        let status = 0;
        try {
          const res = await request(path, {}, 5000);
          status = res.status;
          await res.arrayBuffer();
        } catch {
          /* Recorded as status 0, included in latency. */
        }
        const sample = { ms: performance.now() - start, status, path };
        probes.push(sample);
        await appendFile(
          `${out}/${c.name}.api.jsonl`,
          JSON.stringify({ at: new Date().toISOString(), ...sample }) + '\n',
        );
      }
      if (active) await delay(1500);
    }
  })().catch((error: unknown) => {
    errors.push(String(error));
  });
  return async () => {
    active = false;
    await Promise.all([sampler, probeLoop]);
    const after = await snapshot();
    const detail = await Promise.all(
      c.jobs.map(async (id) => {
        const [job, rows] = await Promise.all([jobView(id), units(id)]);
        const attempts = rows.flatMap((u) =>
          u.processingAttempt_unit.map((a) => ({ ...a, stage: u.stage })),
        );
        const first = attempts.length
          ? Math.min(...attempts.map((a) => a.startedAt.getTime()))
          : null;
        const jobDb = await db.db.processingJob.findUniqueOrThrow({ where: { id } });
        const queueMs = rows.flatMap((u) => {
          const started = u.processingAttempt_unit.map((a) => a.startedAt.getTime());
          return started.length ? [Math.max(0, Math.min(...started) - u.createdAt.getTime())] : [];
        });
        const stages = Object.fromEntries(
          ['probe', 'process'].map((stage) => {
            const ms = attempts
              .filter((a) => a.stage === stage && a.finishedAt)
              .map((a) => a.finishedAt!.getTime() - a.startedAt.getTime());
            return [stage, { ...latency(ms), cumulativeWorkMs: ms.reduce((a, b) => a + b, 0) }];
          }),
        );
        const pagesDone = rows.filter(
          (u) =>
            u.stage === 'process' && u.status === 'succeeded' && u.unitKey.startsWith('pdf_page:'),
        ).length;
        const wall = jobDb.finishedAt
          ? jobDb.finishedAt.getTime() - jobDb.createdAt.getTime()
          : null;
        return {
          jobId: id,
          documentId: jobDb.documentId,
          status: job.status,
          errorCode: job.errorCode,
          progress: job.progress,
          jobEndToEndMs: wall,
          initialQueueWaitMs: first === null ? null : first - jobDb.createdAt.getTime(),
          perUnitCreationToFirstClaim: latency(queueMs),
          stages,
          successfulPdfPages: pagesDone,
          pagesPerMinuteIncludingQueue: wall && pagesDone ? pagesDone / (wall / 60000) : null,
          units: rows.length,
          artifacts: rows.reduce((sum, u) => sum + u.artifact_unit.length, 0),
          attempts: attempts.length,
          retries: attempts.length - rows.filter((u) => u.processingAttempt_unit.length).length,
          failedAttempts: attempts.filter((a) => a.status === 'failed').length,
          errorCodes: Object.fromEntries(
            [...new Set(attempts.flatMap((a) => (a.errorCode ? [a.errorCode] : [])))].map(
              (code) => [code, attempts.filter((a) => a.errorCode === code).length],
            ),
          ),
        };
      }),
    );
    const objects: { documentId: string; versions: number; bytes: number }[] = [];
    for (const documentId of c.documents) {
      let keyMarker: string | undefined,
        versionMarker: string | undefined,
        count = 0,
        bytes = 0;
      do {
        const r = await storage.client.send(
          new ListObjectVersionsCommand({
            Bucket: config.S3_BUCKET,
            Prefix: `organizations/${LOCAL_ORGANIZATION_ID}/documents/${documentId}/`,
            KeyMarker: keyMarker,
            VersionIdMarker: versionMarker,
          }),
        );
        for (const v of r.Versions ?? []) {
          count++;
          bytes += Number(v.Size ?? 0);
        }
        keyMarker = r.IsTruncated ? r.NextKeyMarker : undefined;
        versionMarker = r.NextVersionIdMarker;
      } while (keyMarker);
      objects.push({ documentId, versions: count, bytes });
    }
    const invoiceJobs = await db.db.processingJob.findMany({
      where: { documentId: { in: c.documents }, kind: 'invoice_extraction' },
      select: { id: true },
    });
    const calls = await db.db.invoiceLlmCall.findMany({
      where: { jobId: { in: invoiceJobs.map((j) => j.id) } },
      select: {
        status: true,
        usage: true,
        reservedUsd: true,
        chargedUsd: true,
        provider: true,
        model: true,
        jobId: true,
        adapterVersion: true,
        promptVersion: true,
        promptHash: true,
        schemaHash: true,
        inputHash: true,
        createdAt: true,
        finishedAt: true,
        errorCode: true,
      },
    });
    if (live) {
      const charge = calls.reduce(
        (sum, call) => sum.plus(call.chargedUsd.toString()),
        new Decimal(0),
      );
      const overlap = peakOverlap(
        calls.map((call) => ({ startedAt: call.createdAt, finishedAt: call.finishedAt })),
      );
      c.checks['providerLimits'] = {
        estimatedChargeUsd: charge.toFixed(),
        configuredRunBudgetUsd: config.LLM_RUN_BUDGET_USD,
        spendingWithinRunLimit: charge.lte(config.LLM_RUN_BUDGET_USD),
        peakOverlappingReservations: overlap,
        configuredConcurrency: config.LLM_CONCURRENCY,
        concurrencyWithinLimit: overlap === null ? null : overlap <= config.LLM_CONCURRENCY,
        caveat:
          'Reservation intervals conservatively include preparation; unfinished calls make overlap unknown',
      };
      if (
        !charge.lte(config.LLM_RUN_BUDGET_USD) ||
        (overlap !== null && overlap > config.LLM_CONCURRENCY)
      )
        c.error = 'Provider limits check failed; ledger and measurements retained';
    }
    const serviceMetrics = Object.fromEntries(
      services.map((service) => {
        const samples = resources.filter((s) => s.service === service),
          first = samples[0],
          last = samples.at(-1);
        return [
          service,
          {
            samples: samples.length,
            sampledPeakCgroupBytes: samples.length
              ? Math.max(...samples.map((s) => s.currentBytes))
              : null,
            firstCgroupBytes: first?.currentBytes ?? null,
            lastCgroupBytes: last?.currentBytes ?? null,
            lifetimePeakBytes: last?.lifetimePeakBytes ?? null,
            cpuOneCorePercent:
              first && last && last.atMs > first.atMs && last.cpuUsageUsec >= first.cpuUsageUsec
                ? (100 * (last.cpuUsageUsec - first.cpuUsageUsec)) /
                  ((last.atMs - first.atMs) * 1000)
                : null,
          },
        ];
      }),
    );
    const non200 = probes.filter((p) => p.status !== 200).length;
    c.checks['apiResponsivenessTarget'] = {
      target: 'p95 <= 1000ms and no non-200 probes',
      met: non200 === 0 && (latency(probes.map((p) => p.ms)).p95Ms ?? Infinity) <= 1000,
      non200,
    };
    c.checks['persistedProgressArithmetic'] = 'passed for every sampled progress response';
    if (!live) {
      assert.equal(calls.length, 0, 'Safe benchmark must make no LLM calls');
      c.checks['zeroLlmCalls'] = true;
    }
    c.measurements = {
      wallMs: performance.now() - at,
      jobs: detail,
      services: serviceMetrics,
      apiLatency: latency(probes.map((p) => p.ms)),
      databaseBefore: before[0],
      databaseAfter: after[0],
      objectVersions: objects,
      llmCalls: calls,
      telemetryErrors: errors,
    };
  };
}

async function run(name: string, concurrency: number, action: (c: Case) => Promise<void>) {
  const environment = await profile(name, concurrency);
  const c: Case = {
    name,
    startedAt: new Date().toISOString(),
    profile: environment,
    jobs: [],
    documents: [],
    uploadResults: [],
    checks: {},
  };
  cases.push(c);
  const ids = (await compose('ps', '-q')).trim().split(/\s+/);
  const deployment = await docker(
    'inspect',
    '--format',
    '{"name":{{json .Name}},"imageId":{{json .Image}},"image":{{json .Config.Image}},"memoryBytes":{{json .HostConfig.Memory}},"nanoCpus":{{json .HostConfig.NanoCpus}},"pidsLimit":{{json .HostConfig.PidsLimit}}}',
    ...ids,
  );
  c.checks['deployment'] = deployment
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
  await persist();
  console.log(`START ${name} ${c.startedAt}`);
  const finish = await measure(c),
    start = performance.now();
  try {
    await action(c);
    if (live) {
      assert.equal(c.jobs.length, 1, 'Only one extraction budget per live invocation');
      const source = await jobView(c.jobs[0]!);
      const started = z.object({ id: z.uuid() }).parse(
        await api(`/documents/${c.documents[0]}/invoice-extractions`, {
          method: 'POST',
          headers: { 'idempotency-key': randomUUID() },
          body: JSON.stringify({ sourceJobId: source.id }),
        }),
      );
      const until = Date.now() + deadlineMs,
        began = performance.now();
      const schema = z
        .object({
          id: z.uuid(),
          status: z.string(),
          estimatedChargeUsd: z.string(),
          providerCalls: z.number(),
        })
        .passthrough();
      while (true) {
        const result = schema.parse(await api(`/invoice-extractions/${started.id}`));
        c.checks['liveExtraction'] = { ...result, elapsedMs: performance.now() - began };
        if (terminal(result.status)) break;
        if (Date.now() > until) {
          await api(`/invoice-extractions/${started.id}/cancel`, post('Benchmark live deadline'));
          throw Error('Live extraction deadline exceeded');
        }
        await delay(1500);
      }
    }
  } catch (error) {
    c.error = error instanceof Error ? error.message : String(error);
    for (const id of c.jobs) {
      try {
        if (!terminal((await jobView(id)).status))
          await api(`/jobs/${id}/cancel`, post('Benchmark timeout or failure'));
      } catch {
        /* Preserve original failure. */
      }
    }
  } finally {
    try {
      await finish();
    } catch (error) {
      c.checks['metricsError'] = String(error);
    }
    c.elapsedMs = performance.now() - start;
    c.finishedAt = new Date().toISOString();
    await persist();
    console.log(`END ${name} ${Math.round(c.elapsedMs / 1000)}s ${c.error ?? 'completed'}`);
  }
}

try {
  const pending = await db.db.processingJob.count({
    where: { status: { in: ['queued', 'running'] } },
  });
  assert.equal(
    pending,
    0,
    'Use an idle local stack; benchmark changes worker settings and may inject faults',
  );
  await api('/me');
  report['dockerHost'] = JSON.parse(
    await docker(
      'info',
      '--format',
      '{"cpus":{{json .NCPU}},"memoryBytes":{{json .MemTotal}},"os":{{json .OperatingSystem}},"kernel":{{json .KernelVersion}},"architecture":{{json .Architecture}},"dockerServer":{{json .ServerVersion}}}',
    ),
  ) as unknown;
  report['composeVersions'] = (await compose('ps', '--format', 'json'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
  // Record image identities and limits without dumping container environment/secrets.
  const containerIds = (await compose('ps', '-q')).trim().split(/\s+/);
  report['containers'] = JSON.parse(
    await docker('inspect', '--format', '{{json .Config.Image}}', ...containerIds).then(
      (s) => '[' + s.trim().split('\n').join(',') + ']',
    ),
  ) as unknown;
  await execute(
    'uv',
    [
      'run',
      '--project',
      'services/document-processor',
      '--frozen',
      'python',
      'benchmarks/generate.py',
      '--output',
      `${out}/sources`,
      '--digital-pages',
      String(pages),
      '--ocr-pages',
      String(ocrPages),
    ],
    { timeout: 120000 },
  );
  report['sources'] = JSON.parse(await readFile(`${out}/sources/manifest.json`, 'utf8')) as unknown;
  report['processorVersions'] = (
    await compose(
      'exec',
      '-T',
      'document-processor',
      'python',
      '-c',
      'import sys,importlib.metadata,json; print(json.dumps({"python":sys.version,"packages":{p:importlib.metadata.version(p) for p in ["pdfplumber","pypdfium2","pandas","openpyxl","Pillow"]}}))',
    )
  ).trim();
  report['ocrVersion'] = (
    await compose('exec', '-T', 'document-processor', 'tesseract', '--version')
  ).split('\n')[0];
  await persist();
  const selected = (s: string) => scenario === 'all' || scenario === s;
  if (selected('sweep'))
    for (const n of [1, 2])
      await run(`sweep-worker-${n}`, n, async (c) => {
        await upload(c, [`${out}/sources/pilot.pdf`]);
        assert.ok(
          (await wait(c)).every((j) => j.status === 'succeeded'),
          'Pilot must succeed',
        );
      });
  for (const kind of ['digital', 'scan', 'mixed'])
    if (selected(kind))
      await run(kind, workers, async (c) => {
        await upload(c, [`${out}/sources/${kind}.pdf`]);
        assert.ok(
          (await wait(c)).every((j) => j.status === 'succeeded'),
          'All pages must succeed',
        );
      });
  if (selected('batch'))
    await run(`batch-uploads-${uploads}`, workers, async (c) => {
      const batch = await upload(
        c,
        [
          'digital-invoice.pdf',
          'invoice.jpg',
          'invoice.png',
          'two-frames.tiff',
          'two-sheets.xlsx',
          'legacy.xls',
          'transactions.csv',
          'corrupted.pdf',
        ].map((name) => `tests/fixtures/${name}`),
      );
      const jobs = await wait(c);
      assert.equal(jobs.filter((j) => j.status === 'succeeded').length, 7);
      assert.equal(jobs.filter((j) => j.status === 'failed').length, 1);
      c.checks['independentFileOutcomes'] = batch.files.map((f) => ({
        file: f.name,
        jobId: f.currentJobId,
      }));
    });
  if (selected('resilience')) {
    await run('interruption-recovery', workers, async (c) => {
      await upload(c, [`${out}/sources/recovery.pdf`]);
      await wait(c, (jobs) =>
        jobs.some((j) => j.progress.succeeded >= 2 && j.progress.running > 0),
      );
      const committed = (await units(c.jobs[0]!)).filter((u) => u.status === 'succeeded');
      c.checks['committedBeforeInterruption'] = committed.map((u) => ({
        id: u.id,
        attemptIds: u.processingAttempt_unit.map((a) => a.id),
        artifactIds: u.artifact_unit.map((a) => a.id),
      }));
      restartNeeded = true;
      await compose('kill', '-s', 'SIGKILL', 'worker');
      await delay(3000);
      await compose('start', 'worker');
      restartNeeded = false;
      assert.equal((await wait(c))[0]!.status, 'succeeded');
      const after = await units(c.jobs[0]!);
      for (const old of committed) {
        const now = after.find((u) => u.id === old.id)!;
        assert.deepEqual(
          now.processingAttempt_unit.map((a) => a.id).sort(),
          old.processingAttempt_unit.map((a) => a.id).sort(),
        );
        assert.deepEqual(
          now.artifact_unit.map((a) => a.id).sort(),
          old.artifact_unit.map((a) => a.id).sort(),
        );
      }
      assert.ok(
        after.some((u) => u.processingAttempt_unit.some((a) => a.errorCode === 'WORKER_LOST')),
      );
      c.checks['committedUnitsSurvivedWithoutRepeat'] = true;
      const u = after.find((u) => u.stage === 'process')!;
      const signature = (rows: typeof after) =>
        rows.map((u) => ({
          id: u.id,
          attempts: u.processingAttempt_unit.map((a) => a.id).sort(),
          artifacts: u.artifact_unit.map((a) => a.id).sort(),
        }));
      await Promise.all(
        Array.from({ length: 5 }, () =>
          queue.add(
            'benchmark-replay',
            {
              contractVersion: '2.0',
              organizationId: LOCAL_ORGANIZATION_ID,
              documentId: u.documentId,
              jobId: u.jobId,
              unitId: u.id,
              requestId: randomUUID(),
              dispatchGeneration: u.dispatchGeneration,
            },
            { jobId: randomUUID(), removeOnComplete: true, removeOnFail: true },
          ),
        ),
      );
      const until = Date.now() + 30000;
      while (Date.now() < until) {
        const counts = await queue.getJobCounts('waiting', 'active');
        if (!counts['waiting'] && !counts['active']) break;
        await delay(500);
      }
      assert.deepEqual(signature(await units(u.jobId)), signature(after));
      c.checks['fiveDuplicateDeliveriesNoNewRecords'] = true;
    });
    await run('partial-failure-reprocess', workers, async (c) => {
      const path = `${out}/sources/resource-failure.pdf`;
      await writeFile(path, syntheticPdf(3, 2));
      await upload(c, [path]);
      assert.equal((await wait(c))[0]!.status, 'partially_succeeded');
      const before = (await units(c.jobs[0]!)).filter((u) => u.status === 'succeeded');
      await api(
        `/jobs/${c.jobs[0]}/retry-failed`,
        post('Benchmark retry of explicit oversized-page failure'),
      );
      assert.equal((await wait(c))[0]!.status, 'partially_succeeded');
      const after = await units(c.jobs[0]!);
      for (const old of before)
        assert.equal(after.find((u) => u.id === old.id)!.attemptCount, old.attemptCount);
      assert.equal(
        after.filter((u) => u.stage === 'process' && u.status === 'succeeded').length,
        2,
      );
      c.checks['successfulPagesPreserved'] = true;
      c.checks['invalidPageRemainsExplicitFailureAfterRetry'] = after
        .filter((u) => u.status === 'failed')
        .map((u) => ({ failure: u.failure, attempts: u.attemptCount }));
    });
  }
  if (selected('limits'))
    await run('page-limit', workers, async (c) => {
      const path = `${out}/sources/over-page-limit.pdf`;
      await writeFile(path, syntheticPdf(1001));
      await upload(c, [path]);
      const job = (await wait(c))[0]!;
      assert.equal(job.status, 'failed');
      assert.equal(job.errorCode, 'LIMIT_EXCEEDED');
      c.checks['pageLimitExplicitFailure'] = true;
    });
} catch (error) {
  report['fatalError'] = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  if (restartNeeded) await compose('start', 'worker').catch(() => {});
  if (profileChanged) {
    try {
      await compose(
        'up',
        '-d',
        '--no-deps',
        '--wait',
        '--wait-timeout',
        '120',
        'api',
        'worker',
        'document-processor',
      );
      report['originalConfigurationRestored'] = true;
    } catch (error) {
      report['restoreError'] = String(error);
      process.exitCode = 1;
    }
  }
  report['finishedAt'] = new Date().toISOString();
  if (cases.some((c) => c.error || c.checks['metricsError'])) process.exitCode = 1;
  await persist();
  console.log(`Report: ${out}/report.json`);
  await queue.close();
  await redis.quit();
  storage.close();
  await db.close();
}
