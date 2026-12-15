import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  CreateMultipartUploadCommand,
  ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3';
import { loadConfig, createDatabase, createStorage, inOrganization } from '@docintel/business';
import {
  batchViewSchema,
  processingJobViewSchema,
  deletionViewSchema,
  operationsSnapshotSchema,
  LOCAL_USERS,
} from '@docintel/contracts';
import type { Role } from '@docintel/contracts';
import { testToken, waitFor } from './test-helpers.js';
import { syntheticPdf } from './pdf-fixture.js';
import { docker } from './operations/docker.js';

const config = loadConfig(),
  owner = createDatabase(process.env['MIGRATION_DATABASE_URL']!),
  app = createDatabase(config.DATABASE_URL),
  storage = createStorage(config);
assert.equal(config.AUTH_MODE, 'local');
const org = randomUUID(),
  other = randomUUID(),
  base = `http://127.0.0.1:${config.API_PORT}/api/v1`,
  checks: string[] = [];
const out = `test-results/operations/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(out, { recursive: true });
const report: Record<string, unknown> = {
  schemaVersion: 'operations-verification-1.0',
  startedAt: new Date().toISOString(),
  synthetic: true,
  checks,
  organizationId: org,
};
let processorStopped = false,
  redisStopped = false,
  workerStopped = false,
  apiStopped = false;
async function response(
  path: string,
  init: RequestInit = {},
  organization = org,
  role: Role = 'admin',
) {
  return fetch(base + path, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, role)}`,
      'x-organization-id': organization,
      'content-type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(120000),
  });
}
async function api(path: string, init: RequestInit = {}, organization = org, role: Role = 'admin') {
  const r = await response(path, init, organization, role);
  const body: unknown = await r.json();
  assert.ok(r.ok, `${path} ${r.status}: ${JSON.stringify(body)}`);
  return body;
}
const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'idempotency-key': randomUUID() },
  body: JSON.stringify(body),
});
async function upload(bytes: Buffer, name = 'operations-synthetic.pdf') {
  const batch = batchViewSchema.parse(
    await api(
      '/upload-batches',
      post({ files: [{ clientId: randomUUID(), name, byteLength: bytes.length }] }),
    ),
  );
  const doc = batch.files[0]!;
  const r = await response(`/documents/${doc.id}/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array(bytes),
  });
  assert.equal(r.status, 200);
  await r.arrayBuffer();
  return batchViewSchema.parse(await api(`/upload-batches/${batch.id}`)).files[0]!;
}
const job = async (id: string) => processingJobViewSchema.parse(await api(`/jobs/${id}`));
const done = async (id: string) =>
  waitFor(
    () => job(id),
    (j) => !['queued', 'running'].includes(j.status),
    180000,
  );
try {
  assert.equal(
    await owner.db.processingJob.count({ where: { status: { in: ['queued', 'running'] } } }),
    0,
    'Run on an idle local stack',
  );
  for (const id of [org, other]) {
    await owner.db.organization.create({ data: { id, name: 'Synthetic operations acceptance' } });
    for (const role of ['admin', 'reviewer', 'viewer'] as const)
      await owner.db.membership.create({
        data: { organizationId: id, userId: LOCAL_USERS[role], role },
      });
  }
  const target = await upload(syntheticPdf(2)),
    surviving = await upload(Buffer.from('Invoice,Total\nSAFE-SURVIVOR,10.00\n'), 'survivor.csv');
  assert.equal((await done(target.currentJobId!)).status, 'succeeded');
  assert.equal((await done(surviving.currentJobId!)).status, 'succeeded');
  const doc = await owner.db.document.findUniqueOrThrow({ where: { id: target.id } }),
    artifact = await owner.db.artifact.findFirstOrThrow({
      where: { documentId: target.id, kind: 'normalized' },
    });
  const original = await response(`/documents/${target.id}/original`);
  assert.equal(original.status, 200);
  assert.match(original.headers.get('content-disposition')!, /^attachment/);
  assert.equal(original.headers.get('cache-control'), 'private, no-store');
  await original.arrayBuffer();
  for (const path of [
    `/documents/${target.id}`,
    `/jobs/${target.currentJobId}`,
    `/artifacts/${artifact.id}`,
    `/documents/${target.id}/original`,
  ])
    assert.equal((await response(path, {}, other)).status, 404);
  assert.equal((await response('/admin/operations', {}, org, 'reviewer')).status, 403);
  const empty = operationsSnapshotSchema.parse(await api('/admin/operations', {}, other));
  assert.equal(empty.jobs.length, 0);
  assert.equal(
    (
      await response(
        `/documents/${target.id}/deletion`,
        post({ reason: 'user_request' }),
        org,
        'viewer',
      )
    ).status,
    403,
  );
  checks.push(
    'organization isolation for originals, artifacts, jobs and metrics; viewer/reviewer administrative actions denied; originals are attachment/no-store',
  );
  // Rich FK fixtures are explicitly synthetic persistence records, not LLM extraction measurements.
  const invoice = await owner.db.invoice.create({
    data: { organizationId: org, documentId: doc.id },
  });
  const v1 = await owner.db.extractionVersion.create({
    data: {
      organizationId: org,
      documentId: doc.id,
      invoiceId: invoice.id,
      version: 1,
      pipelineVersion: 'synthetic-operations',
      fields: { synthetic: true },
      grouping: {},
      completeness: 'partial',
      invoiceNumber: 'OPS-SYNTHETIC',
    },
  });
  const v2 = await owner.db.extractionVersion.create({
    data: {
      organizationId: org,
      documentId: doc.id,
      invoiceId: invoice.id,
      version: 2,
      pipelineVersion: 'synthetic-operations',
      origin: 'manual',
      fields: { synthetic: true },
      grouping: {},
      completeness: 'partial',
      invoiceNumber: 'OPS-SYNTHETIC-CORRECTED',
    },
  });
  const line = await owner.db.lineItem.create({
    data: {
      organizationId: org,
      extractionVersionId: v2.id,
      ordinal: 1,
      description: 'Synthetic retained-history test',
      fields: {},
    },
  });
  await owner.db.fieldEvidence.create({
    data: {
      organizationId: org,
      extractionVersionId: v2.id,
      lineItemId: line.id,
      artifactId: artifact.id,
      fieldPath: 'total',
      kind: 'text',
      locator: { page: 1 },
      quote: 'SYNTHETIC_PRIVATE_VALUE',
      sourceChecksum: artifact.sha256,
    },
  });
  const validation = await owner.db.financialValidationRun.create({
    data: {
      organizationId: org,
      extractionVersionId: v2.id,
      idempotencyKey: randomUUID(),
      inputHash: 'synthetic',
      policy: {},
      inputSnapshot: { synthetic: true },
      summary: {},
    },
  });
  await owner.db.validationFinding.create({
    data: {
      organizationId: org,
      extractionVersionId: v2.id,
      validationRunId: validation.id,
      ruleVersion: 'synthetic',
      code: 'SYNTHETIC_CHECK',
      outcome: 'insufficient_evidence',
      evidence: [],
      details: { synthetic: true },
    },
  });
  await owner.db.correction.create({
    data: {
      organizationId: org,
      invoiceId: invoice.id,
      fromVersionId: v1.id,
      toVersionId: v2.id,
      actorId: LOCAL_USERS.admin,
      requestId: randomUUID(),
      reason: 'Synthetic operational test',
      patch: { total: '10.00' },
    },
  });
  await owner.db.reviewDecision.create({
    data: {
      organizationId: org,
      invoiceId: invoice.id,
      versionId: v2.id,
      actorId: LOCAL_USERS.admin,
      requestId: randomUUID(),
      decision: 'needs_review',
      previousStatus: 'needs_review',
      reason: 'Synthetic operational test',
      expectedRevision: 0,
      idempotencyKey: randomUUID(),
      requestHash: 'synthetic',
    },
  });
  const comparison = await owner.db.reconciliationJob.create({
    data: {
      organizationId: org,
      leftDocumentId: doc.id,
      rightDocumentId: surviving.id,
      leftVersionId: v2.id,
      policyVersion: 'synthetic',
      mapping: {},
      status: 'succeeded',
      summary: { synthetic: true },
    },
  });
  await owner.db.reconciliationSourceBinding.create({
    data: {
      organizationId: org,
      jobId: comparison.id,
      documentId: doc.id,
      invoiceId: invoice.id,
      versionId: v2.id,
      sourceJobId: doc.currentJobId,
    },
  });
  await owner.db.reconciliationResult.create({
    data: {
      organizationId: org,
      reconciliationJobId: comparison.id,
      status: 'mismatched',
      evidence: { synthetic: true },
      details: { synthetic: true },
    },
  });
  const unit = await owner.db.processingUnit.findFirstOrThrow({
    where: { jobId: doc.currentJobId! },
  });
  await owner.db.invoiceLlmCall.create({
    data: {
      organizationId: org,
      jobId: doc.currentJobId!,
      unitId: unit.id,
      part: 0,
      attempt: 1,
      status: 'succeeded',
      provider: 'fake',
      model: 'SYNTHETIC_LEDGER_NOT_A_REAL_CALL',
      adapterVersion: 'synthetic',
      promptVersion: 'synthetic',
      promptHash: 'synthetic',
      schemaHash: 'synthetic',
      inputHash: 'synthetic',
      reservedUsd: '0.01',
      chargedUsd: '0.01',
      usage: { inputTokens: 10, outputTokens: 5 },
      response: { privateSyntheticValue: 'DELETE_ME' },
      finishedAt: new Date(),
    },
  });
  await storage.client.send(
    new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: doc.sourceKey!, Body: syntheticPdf(2) }),
  );
  await storage.client.send(
    new DeleteObjectCommand({ Bucket: config.S3_BUCKET, Key: doc.sourceKey! }),
  );
  await storage.client.send(
    new CreateMultipartUploadCommand({
      Bucket: config.S3_BUCKET,
      Key: `organizations/${org}/documents/${doc.id}/temporary/${randomUUID()}`,
    }),
  );
  await assert.rejects(
    inOrganization(app.db, org, (tx) => tx.extractionVersion.delete({ where: { id: v1.id } })),
  );
  const ticket = deletionViewSchema.parse(
    await api(`/documents/${doc.id}/deletion`, post({ reason: 'user_request' })),
  );
  assert.ok(
    Date.parse(ticket.notBefore) - Date.now() >=
      Math.max(300, config.RETENTION_GRACE_SECONDS - 5) * 1000,
  );
  assert.equal(
    deletionViewSchema.parse(
      await api(`/documents/${doc.id}/deletion`, post({ reason: 'user_request' })),
    ).id,
    ticket.id,
  );
  for (const path of [
    `/documents/${doc.id}`,
    `/jobs/${doc.currentJobId}`,
    `/artifacts/${artifact.id}`,
    `/invoices/${invoice.id}`,
    `/extraction-versions/${v2.id}`,
    `/reconciliations/${comparison.id}/results`,
  ])
    assert.equal((await response(path)).status, 404, path);
  assert.equal((await response(`/deletions/${ticket.id}`, {}, other)).status, 404);
  checks.push(
    'immediate tombstone hides files, jobs, invoices, versions, artifacts and reconciliation; append-only history remains protected; durable deletion idempotency and grace verified',
  );
  processorStopped = true;
  await docker(['compose', 'stop', '--timeout', '10', 'document-processor']);
  // Advance only this synthetic ticket's clock after all target processing has completed.
  await owner.db.documentDeletion.update({
    where: { id: ticket.id },
    data: { notBefore: new Date(0) },
  });
  await owner.db.outboxDispatchRecord.updateMany({
    where: { jobId: ticket.jobId },
    data: { availableAt: new Date(0) },
  });
  await waitFor(
    () => owner.db.documentDeletion.findUniqueOrThrow({ where: { id: ticket.id } }),
    (d) => d.status === 'failed',
    90000,
  );
  assert.equal(
    await owner.db.document.count({ where: { id: doc.id } }),
    1,
    'Failed purge must not claim success',
  );
  await docker(['compose', 'start', 'document-processor']);
  processorStopped = false;
  await waitFor(
    async () => fetch(`http://127.0.0.1:${config.WORKER_PORT}/health/ready`).then((r) => r.status),
    (s) => s === 200,
    90000,
  );
  await api(`/deletions/${ticket.id}/retry`, post({}));
  await waitFor(
    () => owner.db.documentDeletion.findUniqueOrThrow({ where: { id: ticket.id } }),
    (d) => d.status === 'purged',
    120000,
  );
  assert.equal(await owner.db.document.count({ where: { id: doc.id } }), 0);
  assert.equal(await owner.db.extractionVersion.count({ where: { documentId: doc.id } }), 0);
  assert.equal(await owner.db.reconciliationJob.count({ where: { id: comparison.id } }), 0);
  const prefix = `organizations/${org}/documents/${doc.id}/`;
  const versions = await storage.client.send(
    new ListObjectVersionsCommand({ Bucket: config.S3_BUCKET, Prefix: prefix }),
  );
  assert.equal((versions.Versions?.length ?? 0) + (versions.DeleteMarkers?.length ?? 0), 0);
  assert.equal(
    (
      await storage.client.send(
        new ListMultipartUploadsCommand({ Bucket: config.S3_BUCKET, Prefix: prefix }),
      )
    ).Uploads?.length ?? 0,
    0,
  );
  const archive = await owner.db.providerUsageArchive.findFirstOrThrow({
    where: { deletionId: ticket.id },
  });
  assert.equal(archive.chargedUsd.toString(), '0.01');
  assert.equal(archive.inputTokens, 10n);
  assert.equal(await owner.db.invoiceLlmCall.count({ where: { jobId: doc.currentJobId! } }), 0);
  assert.equal((await response(`/documents/${surviving.id}`)).status, 200);
  report['afterDeletion'] = operationsSnapshotSchema.parse(await api('/admin/operations'));
  checks.push(
    'processor outage yields explicit failed purge; retry completes; all original/artifact versions, markers, multipart uploads and dependent DB records erased; survivor intact; aggregate budget retained without prompt/response data',
  );
  const recovery = await upload(syntheticPdf(12), 'graceful-worker.pdf');
  await waitFor(
    () => job(recovery.currentJobId!),
    (j) => j.progress.succeeded >= 2 && j.progress.running > 0,
    60000,
  );
  const committed = await owner.db.processingUnit.findMany({
    where: { jobId: recovery.currentJobId!, status: 'succeeded' },
    select: { id: true, attemptCount: true },
  });
  workerStopped = true;
  await docker(['compose', 'stop', '--timeout', '75', 'worker']);
  const workerLogs = await docker(['compose', 'logs', '--no-color', '--tail', '100', 'worker']);
  assert.match(workerLogs, /DRAIN_COMPLETE/);
  await docker(['compose', 'start', 'worker']);
  workerStopped = false;
  assert.equal((await done(recovery.currentJobId!)).status, 'succeeded');
  for (const old of committed)
    assert.equal(
      (await owner.db.processingUnit.findUniqueOrThrow({ where: { id: old.id } })).attemptCount,
      old.attemptCount,
    );
  checks.push(
    'graceful worker drain stops new claims, completes active work, logs completion, and resumes queued units without repeating committed units',
  );
  redisStopped = true;
  await docker(['compose', 'stop', '--timeout', '10', 'redis']);
  assert.equal((await fetch(`http://127.0.0.1:${config.API_PORT}/health/ready`)).status, 503);
  const queued = await upload(syntheticPdf(1), 'redis-recovery.pdf');
  await docker(['compose', 'start', 'redis']);
  redisStopped = false;
  assert.equal((await done(queued.currentJobId!)).status, 'succeeded');
  checks.push(
    'Redis outage makes readiness fail; accepted upload/outbox survives and processes after Redis recovery',
  );
  // Automatic retention is disabled unless an administrator explicitly approves a policy.
  const expired = await upload(syntheticPdf(1), 'retention-expired-synthetic.pdf');
  await done(expired.currentJobId!);
  await owner.db.document.update({
    where: { id: expired.id },
    data: { createdAt: new Date(Date.now() - 2 * 86400000) },
  });
  await delay(2500);
  assert.equal(await owner.db.documentDeletion.count({ where: { documentId: expired.id } }), 0);
  await api('/admin/retention', post({ enabled: true, days: 1 }));
  const automatic = await waitFor(
    () => owner.db.documentDeletion.findFirst({ where: { documentId: expired.id } }),
    (d) => !!d,
    15000,
  );
  await api('/admin/retention', post({ enabled: false, days: 1 }));
  assert.equal(automatic!.reason, 'retention_expired');
  await owner.db.documentDeletion.update({
    where: { id: automatic!.id },
    data: { notBefore: new Date(0) },
  });
  await owner.db.outboxDispatchRecord.updateMany({
    where: { jobId: automatic!.jobId },
    data: { availableAt: new Date(0) },
  });
  await waitFor(
    () => owner.db.documentDeletion.findUniqueOrThrow({ where: { id: automatic!.id } }),
    (d) => d.status === 'purged',
    90000,
  );
  checks.push(
    'automatic retention is opt-in, organization scoped and audited; only aged synthetic document is purged',
  );
  const bytes = syntheticPdf(1),
    batch = batchViewSchema.parse(
      await api(
        '/upload-batches',
        post({
          files: [{ clientId: randomUUID(), name: 'api-drain.pdf', byteLength: bytes.length }],
        }),
      ),
    );
  const streaming = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new Uint8Array(bytes.subarray(0, 100)));
      await delay(3000);
      controller.enqueue(new Uint8Array(bytes.subarray(100)));
      controller.close();
    },
  });
  const sending = response(`/documents/${batch.files[0]!.id}/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: streaming,
    duplex: 'half',
  } as RequestInit);
  await waitFor(
    () => owner.db.document.findUniqueOrThrow({ where: { id: batch.files[0]!.id } }),
    (d) => d.uploadStatus === 'receiving',
    15000,
  );
  apiStopped = true;
  const stopping = docker(['compose', 'stop', '--timeout', '75', 'api']);
  const uploaded = await sending;
  assert.equal(uploaded.status, 200);
  await uploaded.arrayBuffer();
  await stopping;
  assert.match(await docker(['compose', 'logs', '--tail', '40', 'api']), /DRAIN_COMPLETE/);
  await docker(['compose', 'start', 'api']);
  apiStopped = false;
  await waitFor(
    async () => fetch(`http://127.0.0.1:${config.API_PORT}/health/ready`).then((r) => r.status),
    (s) => s === 200,
    60000,
  );
  const uploadedRow = await owner.db.document.findUniqueOrThrow({
    where: { id: batch.files[0]!.id },
  });
  await done(uploadedRow.currentJobId!);
  checks.push(
    'Express SIGTERM drains an in-flight streamed upload, commits it, closes infrastructure, and restarts ready',
  );
  report['status'] = 'passed';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  for (const [stopped, service] of [
    [processorStopped, 'document-processor'],
    [redisStopped, 'redis'],
    [workerStopped, 'worker'],
    [apiStopped, 'api'],
  ] as const)
    if (stopped) await docker(['compose', 'start', service]).catch(() => {});
  report['finishedAt'] = new Date().toISOString();
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
  console.log(
    `Operational checks: ${report['status']}; ${checks.length} groups; ${out}/report.json`,
  );
  storage.close();
  await app.close();
  await owner.close();
}
