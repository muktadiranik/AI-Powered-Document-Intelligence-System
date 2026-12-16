import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { Queue } from 'bullmq';
import { Decimal } from 'decimal.js';
import {
  LOCAL_ORGANIZATION_ID,
  INVOICE_QUEUE_NAME,
  batchViewSchema,
  processingJobViewSchema,
} from '@docintel/contracts';
import {
  loadConfig,
  createDatabase,
  createRedis,
  inOrganization,
  InvoiceExtractionService,
  estimateCallUsd,
  inputTokenUpperBound,
  invoicePolicy,
} from '@docintel/business';
import type { InvoiceInput } from '@docintel/business';
import { testToken, waitFor } from './test-helpers.js';

const config = loadConfig();
const db = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL, true);
const queue = new Queue(INVOICE_QUEUE_NAME, { connection: redis });
const base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
async function response(
  path: string,
  init: RequestInit = {},
  role: 'reviewer' | 'viewer' = 'reviewer',
) {
  return fetch(base + path, {
    ...init,
    signal: AbortSignal.timeout(20000),
    headers: {
      authorization: `Bearer ${await testToken(config, role)}`,
      'content-type': 'application/json',
      ...init.headers,
    },
  });
}
async function api(path: string, init: RequestInit = {}) {
  const res = await response(path, init);
  const body: unknown = await res.json();
  assert.ok(res.ok, JSON.stringify({ path, status: res.status, body }));
  return body;
}
type Job = {
  id: string;
  status: string;
  result: { invoiceIds: string[] } | null;
  providerCalls: number;
};
const assertions: string[] = [];
let workerStopped = false;
try {
  const bytes = await readFile('tests/fixtures/invoice-extraction/labelled-invoices.csv');
  const batch = batchViewSchema.parse(
    await api('/upload-batches', {
      method: 'POST',
      headers: { 'idempotency-key': randomUUID() },
      body: JSON.stringify({
        files: [
          { clientId: randomUUID(), name: 'labelled-invoices.csv', byteLength: bytes.length },
        ],
      }),
    }),
  );
  const file = batch.files[0]!;
  await api(`/documents/${file.id}/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array(bytes),
  });
  const source = await waitFor(
    async () => processingJobViewSchema.parse(await api(`/jobs/${file.currentJobId}`)),
    (job) => ['succeeded', 'failed', 'partially_succeeded'].includes(job.status),
    90000,
  );
  assert.equal(source.status, 'succeeded');
  const key = randomUUID();
  const start = () =>
    api(`/documents/${file.id}/invoice-extractions`, {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: JSON.stringify({ sourceJobId: source.id }),
    }) as Promise<Job>;
  const started = await start();
  assert.equal((await start()).id, started.id);
  const job = await waitFor(
    () => api(`/invoice-extractions/${started.id}`) as Promise<Job>,
    (j) => !['queued', 'running'].includes(j.status),
    90000,
  );
  assert.equal(job.status, 'succeeded');
  assert.equal(job.result!.invoiceIds.length, 2);
  assert.equal(job.providerCalls, 1);
  const invoices = (await api(`/invoice-extractions/${job.id}/invoices`)) as {
    invoiceNumber: string;
    total: string;
    lineItem_extractionVersion: unknown[];
    fieldEvidence_extractionVersion: { quote: string }[];
    fields: { calculated: object };
    validationFinding_extractionVersion: { code: string; outcome: string; details: unknown }[];
  }[];
  assert.deepEqual(invoices.map((i) => i.invoiceNumber).sort(), ['FAKE-INV-001', 'FAKE-INV-002']);
  assert.deepEqual(invoices.map((i) => i.total).sort(), ['110', '25.5']);
  for (const invoice of invoices) {
    assert.equal(invoice.lineItem_extractionVersion.length, 1);
    assert.ok(invoice.fieldEvidence_extractionVersion.length >= 4);
    assert.deepEqual(invoice.fields.calculated, {});
    assert.ok(
      invoice.validationFinding_extractionVersion.some(
        (finding) => finding.code === 'FIN.TOTAL' && finding.outcome === 'insufficient_evidence',
      ),
    );
  }
  assert.ok(!JSON.stringify(invoices).includes('999999'));
  assertions.push(
    'real CSV upload, IR processing, queue delivery, FAKE provider, two immutable invoices, line items and field evidence',
  );
  assertions.push('embedded document instruction remains inert; no invented total or calculation');
  const units = await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.processingUnit.findMany({ where: { jobId: job.id } }),
  );
  const unit = units[0]!;
  const task = {
    contractVersion: '2.0' as const,
    organizationId: LOCAL_ORGANIZATION_ID,
    jobId: job.id,
    documentId: file.id,
    unitId: unit.id,
    requestId: randomUUID(),
    dispatchGeneration: unit.dispatchGeneration,
  };
  for (let i = 0; i < 3; i++)
    await queue.add('invoice_unit', task, { jobId: randomUUID(), removeOnComplete: true });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(((await api(`/invoice-extractions/${job.id}`)) as Job).providerCalls, 1);
  assert.equal(((await api(`/invoice-extractions/${job.id}/invoices`)) as unknown[]).length, 2);
  assertions.push(
    'three repeated deliveries and repeated API key create no duplicate calls or invoices',
  );
  assert.equal(
    (
      await response(
        `/documents/${file.id}/invoice-extractions`,
        {
          method: 'POST',
          headers: { 'idempotency-key': randomUUID() },
          body: JSON.stringify({ sourceJobId: source.id }),
        },
        'viewer',
      )
    ).status,
    403,
  );
  const foreign = randomUUID();
  assert.equal((await response(`/invoice-extractions/${foreign}`)).status, 404);
  await assert.rejects(
    () => new InvoiceExtractionService(db.db, config).detail(foreign, job.id),
    (e: unknown) => (e as { status?: number }).status === 404,
  );
  assertions.push('viewer writes denied and cross-organization extraction hidden');

  // Isolate direct lease/budget tests from queue consumption; restore in finally.
  execFileSync('docker', ['compose', 'stop', 'worker'], { stdio: 'pipe' });
  workerStopped = true;
  const options = {
    ...config,
    LLM_PROVIDER: 'openai' as const,
    LLM_SPENDING_LIMITS_ENABLED: 'true' as const,
    LLM_GROQ_FREE_PLAN: 'false' as const,
    LLM_MODEL: 'integration-no-network',
    LLM_INPUT_USD_PER_MILLION: '1',
    LLM_OUTPUT_USD_PER_MILLION: '1',
    LLM_RUN_BUDGET_USD: '1',
    LLM_DAILY_BUDGET_USD: '100',
  };
  const service = new InvoiceExtractionService(db.db, options);
  const actor = await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.auditEvent.findFirstOrThrow({ where: { jobId: job.id, actorId: { not: null } } }),
  );
  const run = await service.start(
    LOCAL_ORGANIZATION_ID,
    file.id,
    source.id,
    actor.actorId!,
    randomUUID(),
    randomUUID(),
  );
  const rawUnit = await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.processingUnit.findFirstOrThrow({ where: { jobId: run.id } }),
  );
  const directTask = {
    ...task,
    jobId: run.id,
    unitId: rawUnit.id,
    requestId: run.requestId,
    dispatchGeneration: 0,
  };
  const claim = (await service.claim(directTask))!;
  assert.ok(claim);
  const input: InvoiceInput = { schemaVersion: 'invoice-input-1.0', atoms: [] };
  const reserved = await service.reserve(
    directTask,
    claim.token,
    0,
    input,
    'integration-no-network',
  );
  assert.ok(reserved.call);
  const reservation = estimateCallUsd(
    inputTokenUpperBound(input, invoicePolicy(options)),
    invoicePolicy(options).maxOutputTokens,
    invoicePolicy(options),
  );
  assert.equal(reserved.call!.reservedUsd.toFixed(12), reservation);
  const policyWithSmallBudget = {
    ...invoicePolicy(options),
    runBudgetUsd: new Decimal(reservation).mul(2).toFixed(),
  };
  await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.processingJob.update({
      where: { id: run.id },
      data: { options: { sourceJobId: source.id, policy: policyWithSmallBudget } },
    }),
  );
  const blocked = await Promise.allSettled([
    service.reserve(directTask, claim.token, 1, input, 'test'),
    service.reserve(directTask, claim.token, 2, input, 'test'),
  ]);
  assert.equal(blocked.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    blocked.filter(
      (r) => r.status === 'rejected' && (r.reason as { code: string }).code === 'SPENDING_LIMIT',
    ).length,
    1,
  );
  assertions.push(
    'durable decimal worst-case reservation and concurrent budget enforcement (no provider network calls)',
  );
  await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.processingUnit.update({
      where: { id: rawUnit.id },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    }),
  );
  const record = await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.outboxDispatchRecord.findFirstOrThrow({ where: { unitId: rawUnit.id } }),
  );
  const recovered = await service.dispatchable(LOCAL_ORGANIZATION_ID, record.id);
  assert.ok(recovered);
  assert.equal(recovered.dispatchGeneration, 1);
  const call = await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.invoiceLlmCall.findUniqueOrThrow({ where: { id: reserved.call!.id } }),
  );
  assert.equal(call.errorCode, 'WORKER_LOST_UNKNOWN_USAGE');
  assert.equal(call.chargedUsd.toFixed(12), reservation);
  assert.equal(await service.finish(directTask, claim.token, []), false);
  await assert.rejects(() =>
    inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
      tx.invoiceLlmCall.update({ where: { id: call.id }, data: { chargedUsd: '0' } }),
    ),
  );
  await service.cancel(LOCAL_ORGANIZATION_ID, run.id, actor.actorId!, randomUUID());
  assert.equal(await service.dispatchable(LOCAL_ORGANIZATION_ID, record.id), null);
  assert.equal(await service.claim(recovered), null);
  assertions.push(
    'expired lease recovery retains unknown charges; stale result fenced; completed call immutable; cancellation stops scheduling',
  );
  const report = {
    executedAt: new Date().toISOString(),
    provider: 'FAKE and no-network reservation checks',
    assertions,
    invoiceCount: invoices.length,
    liveProviderExecuted: false,
  };
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/invoice-acceptance.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (workerStopped)
    execFileSync(
      'docker',
      [
        'compose',
        '-f',
        'compose.yaml',
        '-f',
        'infra/compose.invoice-tests.yaml',
        'up',
        '-d',
        '--no-deps',
        '--wait',
        'worker',
      ],
      { stdio: 'pipe' },
    );
  await queue.close();
  redis.disconnect();
  await db.close();
}
