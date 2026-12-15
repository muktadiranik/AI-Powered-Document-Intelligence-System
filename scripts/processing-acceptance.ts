import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { Queue } from 'bullmq';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import {
  batchViewSchema,
  processingJobViewSchema,
  LOCAL_ORGANIZATION_ID,
  LOCAL_USERS,
  PROCESSING_QUEUE_NAME,
} from '@docintel/contracts';
import {
  loadConfig,
  createDatabase,
  createStorage,
  createRedis,
  inOrganization,
} from '@docintel/business';
import { testToken, waitFor } from './test-helpers.js';
import { syntheticPdf } from './pdf-fixture.js';

const config = loadConfig();
assert.equal(config.AUTH_MODE, 'local');
assert.ok(
  process.env['MIGRATION_DATABASE_URL'],
  'Local owner DSN required for isolated test fixtures',
);
const owner = createDatabase(process.env['MIGRATION_DATABASE_URL']);
const app = createDatabase(config.DATABASE_URL);
const storage = createStorage(config);
const redis = createRedis(config.REDIS_URL, true);
const queue = new Queue(PROCESSING_QUEUE_NAME, { connection: redis });
const base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
const org = randomUUID();
const documents: string[] = [];
const results: string[] = [];
let restartNeeded = false;
async function request(
  path: string,
  init: RequestInit = {},
  organization = LOCAL_ORGANIZATION_ID,
  role: 'reviewer' | 'viewer' = 'reviewer',
) {
  return fetch(base + path, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, role)}`,
      'content-type': 'application/json',
      'x-organization-id': organization,
      ...init.headers,
    },
    signal: AbortSignal.timeout(130000),
  });
}
async function api(path: string, init: RequestInit = {}) {
  const response = await request(path, init);
  const body: unknown = await response.json();
  assert.ok(response.ok, JSON.stringify({ path, status: response.status, body }));
  return body;
}
async function create(files: { name: string; bytes: Buffer }[]) {
  const manifest = {
    files: files.map((file) => ({
      clientId: randomUUID(),
      name: file.name,
      byteLength: file.bytes.length,
    })),
  };
  const key = randomUUID();
  const batch = batchViewSchema.parse(
    await api('/upload-batches', {
      method: 'POST',
      body: JSON.stringify(manifest),
      headers: { 'idempotency-key': key },
    }),
  );
  documents.push(...batch.files.map((file) => file.id));
  const again = batchViewSchema.parse(
    await api('/upload-batches', {
      method: 'POST',
      body: JSON.stringify(manifest),
      headers: { 'idempotency-key': key },
    }),
  );
  assert.equal(again.id, batch.id);
  assert.equal(
    (
      await request('/upload-batches', {
        method: 'POST',
        body: JSON.stringify({ files: [{ ...manifest.files[0], name: 'different' }] }),
        headers: { 'idempotency-key': key },
      })
    ).status,
    409,
  );
  for (let index = 0; index < files.length; index++) {
    const file = batch.files.find(
      (file) => file.uploadClientId === manifest.files[index]!.clientId,
    )!;
    const response = await request(`/documents/${file.id}/content`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(files[index]!.bytes),
    });
    assert.ok(
      [200, 415, 422].includes(response.status),
      `Unexpected upload status ${response.status}`,
    );
    await response.arrayBuffer();
  }
  return batchViewSchema.parse(await api(`/upload-batches/${batch.id}`));
}
const getJob = async (id: string) => processingJobViewSchema.parse(await api(`/jobs/${id}`));
const done = (id: string, timeout = 120000) =>
  waitFor(
    () => getJob(id),
    (job) => !['queued', 'running'].includes(job.status),
    timeout,
  );
const units = (jobId: string) =>
  owner.db.processingUnit.findMany({
    where: { jobId },
    orderBy: { unitKey: 'asc' },
    include: { artifact_unit: true, processingAttempt_unit: true },
  });
const reason = JSON.stringify({ reason: 'Synthetic ingestion acceptance test' });
const post = (path: string) => api(path, { method: 'POST', body: reason });
const docker = (...args: string[]) =>
  execFileSync('docker', ['compose', ...args], { stdio: 'pipe', timeout: 30000 });
try {
  await owner.db.organization.create({ data: { id: org, name: 'Ingestion acceptance isolation' } });
  await owner.db.membership.create({
    data: { organizationId: org, userId: LOCAL_USERS.reviewer, role: 'reviewer' },
  });
  const names = [
    'digital-invoice.pdf',
    'invoice.jpg',
    'invoice.png',
    'two-frames.tiff',
    'two-sheets.xlsx',
    'legacy.xls',
    'transactions.csv',
    'corrupted.pdf',
  ];
  const files = await Promise.all(
    names.map(async (name) => ({ name, bytes: await readFile(`tests/fixtures/${name}`) })),
  );
  files.push({ name: 'unsupported.pdf', bytes: Buffer.from([0, 1, 2, 3, 4]) });
  // A PDF whose filename resembles another format must be classified by its bytes.
  files[0]!.name = '../../misnamed.csv';
  const batch = await create(files);
  for (const file of batch.files) {
    const job = await done(file.currentJobId!);
    const corrupt = ['corrupted.pdf', 'unsupported.pdf'].includes(file.name);
    assert.equal(
      job.status,
      corrupt ? 'failed' : 'succeeded',
      `${file.name}: ${job.status} ${job.errorCode}`,
    );
    if (!corrupt) {
      const persisted = await owner.db.document.findUniqueOrThrow({ where: { id: file.id } });
      const bytes = files.find((input) => input.name === file.name)!.bytes;
      assert.equal(persisted.sha256, createHash('sha256').update(bytes).digest('hex'));
      assert.ok(
        persisted.sourceKey?.startsWith(
          `organizations/${LOCAL_ORGANIZATION_ID}/documents/${file.id}/sources/`,
        ),
      );
      assert.ok(!persisted.sourceKey!.includes('misnamed'));
      assert.ok(persisted.sourceVersion);
      assert.equal(persisted.reviewStatus, 'unreviewed');
      assert.equal(job.progress.percent, 100);
    }
  }
  results.push(
    'mixed batch: all seven valid formats succeed; corrupt PDF and unsupported bytes fail independently; manifest replay returns same batch; SHA-256 and safe immutable source keys verified',
  );
  const first = batch.files.find((file) => file.name === '../../misnamed.csv')!;
  const normalized = (await units(first.currentJobId!)).find((unit) => unit.stage === 'process')!;
  const artifact = normalized.artifact_unit[0]!;
  const content = (await api(`/artifacts/${artifact.id}`)) as { text: string; regions: unknown[] };
  assert.match(content.text, /INV-0001/);
  assert.ok(content.regions.length);
  assert.equal(
    (await units(batch.files.find((file) => file.name === 'two-frames.tiff')!.currentJobId!))
      .length,
    3,
  );
  assert.equal(
    (await units(batch.files.find((file) => file.name === 'two-sheets.xlsx')!.currentJobId!))
      .length,
    3,
  );
  const duplicate = await create([{ name: 'identical.pdf', bytes: files[0]!.bytes }]);
  await done(duplicate.files[0]!.currentJobId!);
  assert.ok(duplicate.files[0]!.identicalContentToId);
  assert.equal(
    await owner.db.invoice.count({
      where: { documentId: { in: [first.id, duplicate.files[0]!.id] } },
    }),
    0,
  );
  results.push(
    'page/frame/sheet units and PDF text-region artifacts verified; byte-identical upload remains a separate document and creates no duplicate invoice claim',
  );
  const before = await units(first.currentJobId!);
  const task = {
    contractVersion: '2.0',
    organizationId: LOCAL_ORGANIZATION_ID,
    documentId: first.id,
    jobId: first.currentJobId!,
    unitId: normalized.id,
    requestId: randomUUID(),
    dispatchGeneration: normalized.dispatchGeneration,
  };
  await Promise.all(
    Array.from({ length: 5 }, () =>
      queue.add('replayed', task, {
        jobId: randomUUID(),
        removeOnComplete: true,
        removeOnFail: true,
      }),
    ),
  );
  await waitFor(
    () => queue.getJobCounts('waiting', 'active'),
    (counts) => !counts['waiting'] && !counts['active'],
  );
  const after = await units(first.currentJobId!);
  assert.equal(after.length, before.length);
  assert.equal(
    after.reduce((sum, u) => sum + u.processingAttempt_unit.length, 0),
    before.reduce((sum, u) => sum + u.processingAttempt_unit.length, 0),
  );
  assert.equal(
    after.reduce((sum, u) => sum + u.artifact_unit.length, 0),
    before.reduce((sum, u) => sum + u.artifact_unit.length, 0),
  );
  results.push('five repeated BullMQ deliveries create no extra units, attempts or artifacts');
  for (const path of [
    `/documents/${first.id}`,
    `/jobs/${first.currentJobId}`,
    `/jobs/${first.currentJobId}/units`,
    `/upload-batches/${batch.id}`,
    `/artifacts/${artifact.id}`,
  ])
    assert.equal((await request(path, {}, org)).status, 404, path);
  assert.equal(
    await inOrganization(app.db, org, (tx) => tx.document.count({ where: { id: first.id } })),
    0,
  );
  assert.equal(
    (
      await request(
        '/upload-batches',
        { method: 'POST', body: '{}', headers: { 'idempotency-key': randomUUID() } },
        LOCAL_ORGANIZATION_ID,
        'viewer',
      )
    ).status,
    403,
  );
  results.push(
    'cross-organization document/job/unit/batch/artifact access returns 404; RLS and viewer write denial verified',
  );
  const tooManyPages = await create([{ name: 'page-limit.pdf', bytes: syntheticPdf(1001) }]);
  const limited = await done(tooManyPages.files[0]!.currentJobId!);
  assert.equal(limited.status, 'failed');
  assert.equal(limited.errorCode, 'LIMIT_EXCEEDED');
  const oversized = batchViewSchema.parse(
    await api('/upload-batches', {
      method: 'POST',
      headers: { 'idempotency-key': randomUUID() },
      body: JSON.stringify({
        files: [
          { clientId: randomUUID(), name: 'too-large.pdf', byteLength: config.MAX_FILE_BYTES + 1 },
        ],
      }),
    }),
  );
  documents.push(...oversized.files.map((file) => file.id));
  assert.equal(oversized.files[0]!.uploadStatus, 'rejected');
  assert.equal(oversized.files[0]!.uploadError?.code, 'FILE_TOO_LARGE');
  results.push(
    '1,001-page PDF fails the configured page limit; oversize manifest entry is rejected without uploading bytes',
  );
  const partial = await create([{ name: 'partial.pdf', bytes: syntheticPdf(3, 2) }]);
  const partialId = partial.files[0]!.currentJobId!;
  assert.equal((await done(partialId)).status, 'partially_succeeded');
  const initial = await units(partialId);
  assert.equal(initial.filter((u) => u.stage === 'process' && u.status === 'succeeded').length, 2);
  assert.equal(initial.filter((u) => u.status === 'failed').length, 1);
  await post(`/jobs/${partialId}/retry-failed`);
  assert.equal((await done(partialId)).status, 'partially_succeeded');
  for (const unit of initial.filter((u) => u.status === 'succeeded'))
    assert.equal(
      (await units(partialId)).find((u) => u.id === unit.id)!.processingAttempt_unit.length,
      unit.processingAttempt_unit.length,
    );
  const oldArtifacts = initial.flatMap((u) => u.artifact_unit.map((a) => a.id));
  const next = processingJobViewSchema.parse(
    await api(`/documents/${partial.files[0]!.id}/reprocess`, {
      method: 'POST',
      body: reason,
      headers: { 'idempotency-key': randomUUID() },
    }),
  );
  assert.equal(next.runVersion, 2);
  assert.notEqual(next.id, partialId);
  assert.equal((await done(next.id)).status, 'partially_succeeded');
  assert.equal(
    await owner.db.artifact.count({ where: { id: { in: oldArtifacts } } }),
    oldArtifacts.length,
  );
  results.push(
    'failed page preserves two successful pages; failed-only retry preserves successful attempt counts; full reprocessing creates version 2 and retains prior artifacts',
  );
  let transient: Awaited<ReturnType<typeof create>>;
  try {
    docker('stop', 'document-processor');
    transient = await create([{ name: 'temporary-outage.pdf', bytes: files[0]!.bytes }]);
    const failed = await done(transient.files[0]!.currentJobId!);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.errorCode, 'PROCESSOR_UNAVAILABLE');
    const attempts = (await units(failed.id))[0]!.processingAttempt_unit.sort(
      (a, b) => a.number - b.number,
    );
    assert.equal(attempts.length, 3);
    assert.ok(attempts.every((attempt) => attempt.status === 'failed'));
    for (let i = 1; i < attempts.length; i++)
      assert.ok(
        attempts[i]!.startedAt.getTime() - attempts[i - 1]!.finishedAt!.getTime() >=
          1000 * 2 ** (i - 1),
      );
  } finally {
    docker('start', 'document-processor');
  }
  await waitFor(
    async () => fetch(`http://127.0.0.1:${config.WORKER_PORT}/health/ready`),
    (response) => response.ok,
    60000,
  );
  await post(`/jobs/${transient!.files[0]!.currentJobId}/retry-failed`);
  assert.equal((await done(transient!.files[0]!.currentJobId!)).status, 'succeeded');
  results.push(
    'processor outage exhausts exactly three persisted attempts with bounded exponential backoff; explicit failed-unit retry succeeds after restoration',
  );
  const large = await create([{ name: 'thousand-pages-cancel.pdf', bytes: syntheticPdf(1000) }]);
  const largeJob = large.files[0]!.currentJobId!;
  await waitFor(
    () => getJob(largeJob),
    (job) => job.progress.discoveryComplete && job.progress.running > 0,
    120000,
  );
  assert.equal((await getJob(largeJob)).progress.total, 1001);
  assert.ok(
    (await owner.db.outboxDispatchRecord.count({
      where: { jobId: largeJob, deliveredAt: null },
    })) <= config.MAX_SCHEDULED_UNITS,
  );
  await post(`/jobs/${largeJob}/cancel`);
  const orphan = await owner.db.objectCleanup.findFirstOrThrow({
    where: { jobId: largeJob, attemptId: { not: null }, status: 'pending' },
  });
  await storage.client.send(
    new PutObjectCommand({
      Bucket: config.S3_BUCKET,
      Key: orphan.objectKey,
      Body: 'simulated uncommitted output after worker loss',
    }),
  );
  const cancelled = await getJob(largeJob);
  assert.equal(cancelled.status, 'cancelled');
  const attemptCount = await owner.db.processingAttempt.count({ where: { jobId: largeJob } });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal(
    await owner.db.processingAttempt.count({ where: { jobId: largeJob } }),
    attemptCount,
  );
  assert.equal(
    await owner.db.outboxDispatchRecord.count({ where: { jobId: largeJob, deliveredAt: null } }),
    0,
  );
  assert.equal(
    await owner.db.processingUnit.count({
      where: { jobId: largeJob, status: { in: ['queued', 'running'] } },
    }),
    0,
  );
  results.push(
    '1,000-page synthetic PDF discovers 1,001 persisted units; scheduling remains bounded; cancellation fences running attempts and stops further scheduling',
  );
  const recovery = await create([{ name: 'crash-recovery.pdf', bytes: syntheticPdf(12) }]);
  const recoveryId = recovery.files[0]!.currentJobId!;
  await waitFor(
    () => getJob(recoveryId),
    (job) => job.progress.succeeded >= 2 && job.progress.running > 0,
    120000,
  );
  const committed = (await units(recoveryId)).filter((u) => u.status === 'succeeded');
  docker('kill', '-s', 'SIGKILL', 'worker');
  restartNeeded = true;
  docker('start', 'worker');
  restartNeeded = false;
  assert.equal((await done(recoveryId, 180000)).status, 'succeeded');
  const recovered = await units(recoveryId);
  assert.ok(
    recovered.some((u) => u.processingAttempt_unit.some((a) => a.errorCode === 'WORKER_LOST')),
  );
  for (const unit of committed)
    assert.equal(
      recovered.find((u) => u.id === unit.id)!.processingAttempt_unit.length,
      unit.processingAttempt_unit.length,
    );
  results.push(
    'SIGKILL worker interruption recovers expired leases, records WORKER_LOST, and resumes without repeating committed units',
  );
  const cleanups = await owner.db.objectCleanup.findMany({
    where: { documentId: { in: documents }, status: { not: 'retained' }, attemptId: { not: null } },
  });
  assert.ok(cleanups.length > 0);
  await waitFor(
    () =>
      owner.db.objectCleanup.count({
        where: { id: { in: cleanups.map((row) => row.id) }, status: 'pending' },
      }),
    (count) => count === 0,
    120000,
  );
  for (const item of cleanups) {
    await assert.rejects(
      () => storage.readObject(item.objectKey),
      (error: unknown) =>
        Boolean(
          error &&
            typeof error === 'object' &&
            '$metadata' in error &&
            (error.$metadata as { httpStatusCode?: number }).httpStatusCode === 404,
        ),
    );
  }
  results.push(
    'uncommitted attempt outputs are deleted by durable cleanup records after capability expiration',
  );
  await mkdir('test-results', { recursive: true });
  await writeFile(
    'test-results/processing-acceptance.json',
    JSON.stringify(
      {
        executedAt: new Date().toISOString(),
        results,
        documentCount: documents.length,
        scope:
          'synthetic functional acceptance; no accuracy, throughput, cost or peak-memory benchmark',
      },
      null,
      2,
    ),
  );
  for (const result of results) console.log(`PASS ${result}`);
} finally {
  if (restartNeeded) docker('start', 'worker');
  // Keep immutable synthetic run history for inspection. These IDs are never used for customer records.
  await owner.db.membership.deleteMany({ where: { organizationId: org } });
  await owner.db.organization.delete({ where: { id: org } });
  await queue.close();
  redis.disconnect();
  storage.close();
  await app.close();
  await owner.close();
}
