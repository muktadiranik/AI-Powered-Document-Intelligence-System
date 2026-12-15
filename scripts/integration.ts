import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { Pool } from 'pg';
import {
  createDatabase,
  inOrganization,
  loadConfig,
  SearchRepository,
  serializeForApi,
  createStorage,
  ExecutionService,
} from '@docintel/business';
import { LOCAL_ORGANIZATION_ID, readinessSchema, jobResponseSchema } from '@docintel/contracts';
import { testToken, waitFor } from './test-helpers.js';

const config = loadConfig();
assert.ok(
  process.env['MIGRATION_DATABASE_URL'],
  'Local migration owner URL is required for isolated integration fixtures',
);
const owner = createDatabase(process.env['MIGRATION_DATABASE_URL']);
const app = createDatabase(config.DATABASE_URL);
const otherOrganizationId = randomUUID();
const documentId = randomUUID();
const otherDocumentId = randomUUID();
const invoiceId = randomUUID();
const versionId = randomUUID();
const chunkId = randomUUID();
const profileId = randomUUID();
const leaseJobId = randomUUID();
const storage = createStorage(config);
const completed: string[] = [];
const base = process.env['API_TEST_URL'] ?? `http://127.0.0.1:${config.API_PORT}`;
const reviewer = await testToken(config, 'reviewer');
async function api(path: string, token = reviewer, init: RequestInit = {}) {
  return fetch(`${base}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(6000),
  });
}
try {
  const readiness = await api('/health/ready');
  assert.equal(readiness.status, 200);
  assert.equal(readinessSchema.parse(await readiness.json()).status, 'ready');
  assert.equal((await fetch(`${base}/api/v1/me`)).status, 401);
  const viewer = await testToken(config, 'viewer');
  const admin = await testToken(config, 'admin');
  assert.equal((await api('/api/v1/me')).status, 200);
  assert.equal((await api('/api/v1/admin/foundation', reviewer)).status, 403);
  assert.equal((await api('/api/v1/admin/foundation', admin)).status, 200);
  assert.equal(
    (
      await api('/api/v1/system/checks', viewer, {
        method: 'POST',
        body: '{}',
        headers: { 'Idempotency-Key': randomUUID() },
      })
    ).status,
    403,
  );
  completed.push('live API authentication and role authorization');
  await owner.db.organization.create({
    data: { id: otherOrganizationId, name: 'Integration isolation fixture' },
  });
  await owner.db.document.create({
    data: {
      id: documentId,
      organizationId: LOCAL_ORGANIZATION_ID,
      name: 'integration-invoice.pdf',
      mediaType: 'application/pdf',
    },
  });
  await owner.db.document.create({
    data: {
      id: otherDocumentId,
      organizationId: otherOrganizationId,
      name: 'private-other-tenant.pdf',
      mediaType: 'application/pdf',
    },
  });
  assert.equal(
    (
      await inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
        tx.document.findMany({ where: { id: otherDocumentId } }),
      )
    ).length,
    0,
  );
  assert.equal(
    (await app.db.document.findMany()).length,
    0,
    'RLS must fail closed after transaction context is released',
  );
  await assert.rejects(() =>
    inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
      tx.sourcePage.create({
        data: { organizationId: LOCAL_ORGANIZATION_ID, documentId: otherDocumentId, ordinal: 1 },
      }),
    ),
  );
  assert.equal(
    (
      await api('/api/v1/documents', reviewer, {
        headers: { 'X-Organization-Id': otherOrganizationId },
      })
    ).status,
    403,
  );
  completed.push('real PostgreSQL RLS, pooled context reset and composite tenant foreign keys');
  await owner.db.invoice.create({
    data: { id: invoiceId, organizationId: LOCAL_ORGANIZATION_ID, documentId },
  });
  await owner.db.extractionVersion.create({
    data: {
      id: versionId,
      organizationId: LOCAL_ORGANIZATION_ID,
      invoiceId,
      documentId,
      version: 1,
      pipelineVersion: 'integration',
      fields: {},
      grouping: {},
      completeness: 'complete',
      total: '12345678901234567890123456.123456789012',
    },
  });
  const extraction = await inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
    tx.extractionVersion.findUniqueOrThrow({ where: { id: versionId } }),
  );
  assert.equal(
    (serializeForApi(extraction) as { total: string }).total,
    '12345678901234567890123456.123456789012',
  );
  await assert.rejects(() =>
    inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
      tx.extractionVersion.update({ where: { id: versionId }, data: { total: '0' } }),
    ),
  );
  completed.push('Decimal(38,12) round-trip and immutable extraction guard');
  await owner.db.searchChunk.create({
    data: {
      id: chunkId,
      organizationId: LOCAL_ORGANIZATION_ID,
      documentId,
      kind: 'source_text',
      ordinal: 1,
      text: 'supplier alpha invoice INV-001 total 0.30',
      locator: { page: 1 },
    },
  });
  await owner.db.embeddingProfile.create({
    data: {
      id: profileId,
      organizationId: LOCAL_ORGANIZATION_ID,
      provider: 'test',
      model: 'fixture',
      modelVersion: randomUUID(),
      dimensions: 2,
    },
  });
  const search = new SearchRepository();
  await inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
    search.insertEmbedding(
      tx,
      LOCAL_ORGANIZATION_ID,
      chunkId,
      profileId,
      createHash('sha256').update('fixture').digest('hex'),
      [1, 0],
    ),
  );
  const matches = await inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
    search.nearest(tx, LOCAL_ORGANIZATION_ID, profileId, [1, 0]),
  );
  assert.equal(matches[0]?.id, chunkId);
  assert.equal(
    (
      await inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
        search.keyword(tx, LOCAL_ORGANIZATION_ID, 'alpha'),
      )
    )[0]?.id,
    chunkId,
  );
  await assert.rejects(() =>
    inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
      search.insertEmbedding(tx, LOCAL_ORGANIZATION_ID, chunkId, profileId, 'fixture', [1, 0, 0]),
    ),
  );
  await inOrganization(app.db, LOCAL_ORGANIZATION_ID, (tx) =>
    search.keyword(tx, LOCAL_ORGANIZATION_ID, "alpha'); DROP TABLE documents; --"),
  );
  assert.equal(await owner.db.document.count({ where: { id: documentId } }), 1);
  completed.push('parameterized pgvector exact search, FTS trigger and dimension checks');
  await storage.ready();
  await storage.roundTrip(LOCAL_ORGANIZATION_ID, randomUUID());
  completed.push('scoped S3 identity and immutable-version PUT/GET/DELETE round-trip');
  assert.ok(config.DISPATCH_DATABASE_URL);
  const dispatcher = new Pool({ connectionString: config.DISPATCH_DATABASE_URL });
  try {
    await dispatcher.query('SELECT id, "organizationId" FROM outbox_dispatch_records LIMIT 1');
    await assert.rejects(() => dispatcher.query('SELECT * FROM documents'));
  } finally {
    await dispatcher.end();
  }
  completed.push('restricted dispatcher role cannot read documents');
  await owner.db.processingJob.create({
    data: {
      id: leaseJobId,
      organizationId: LOCAL_ORGANIZATION_ID,
      kind: 'infrastructure_check',
      requestId: randomUUID(),
      idempotencyKey: randomUUID(),
    },
  });
  const executor = new ExecutionService(app.db);
  const leasePayload = {
    contractVersion: '1.0' as const,
    organizationId: LOCAL_ORGANIZATION_ID,
    jobId: leaseJobId,
    requestId: randomUUID(),
  };
  const first = await executor.begin(leasePayload);
  assert.ok(first);
  assert.equal(await executor.begin(leasePayload), null);
  assert.equal(await executor.finish(leasePayload, randomUUID(), 1, {}, false), false);
  await owner.db.processingJob.update({
    where: { id: leaseJobId },
    data: { leaseExpiresAt: new Date(Date.now() - 1000) },
  });
  const second = await executor.begin(leasePayload);
  assert.ok(second);
  assert.equal(second.number, 2);
  assert.equal(await executor.finish(leasePayload, first.token, 1, {}, false), false);
  assert.equal(
    await executor.finish(leasePayload, second.token, 2, { syntheticLeaseTest: true }, false),
    true,
  );
  completed.push('database lease fencing rejects duplicate and expired worker commits');
  const key = randomUUID();
  const responses = await Promise.all(
    [0, 1].map(() =>
      api('/api/v1/system/checks', reviewer, {
        method: 'POST',
        body: '{}',
        headers: { 'Idempotency-Key': key },
      }),
    ),
  );
  for (const response of responses) assert.equal(response.status, 202);
  const jobs = await Promise.all(
    responses.map(async (response) => jobResponseSchema.parse(await response.json())),
  );
  assert.equal(jobs[0]?.id, jobs[1]?.id);
  const id = jobs[0]!.id;
  const final = await waitFor(
    async () => jobResponseSchema.parse(await (await api(`/api/v1/jobs/${id}`)).json()),
    (job) => job.status === 'succeeded',
  );
  assert.equal(final.status, 'succeeded');
  assert.equal(await owner.db.outboxDispatchRecord.count({ where: { jobId: id } }), 1);
  assert.equal(
    await owner.db.processingAttempt.count({ where: { jobId: id, status: 'succeeded' } }),
    1,
  );
  completed.push(
    'concurrent idempotent command â†’ committed outbox â†’ BullMQ â†’ Python/storage â†’ database result',
  );
  const worker = await fetch(`http://127.0.0.1:${config.WORKER_PORT}/health/ready`);
  assert.equal(worker.status, 200);
  const web = await fetch(`http://127.0.0.1:${process.env['WEB_PORT'] ?? '15173'}`);
  assert.equal(web.status, 200);
  assert.match(await web.text(), /Document Intelligence/);
  const proxy = await fetch(`http://127.0.0.1:${process.env['WEB_PORT'] ?? '15173'}/api/v1/me`, {
    headers: { Authorization: `Bearer ${reviewer}` },
  });
  assert.equal(proxy.status, 200);
  completed.push('worker readiness and frontend reverse proxy reach the real Express API');
  const versions = await owner.db
    .$queryRaw`SELECT version(), (SELECT extversion FROM pg_extension WHERE extname='vector') AS pgvector`;
  console.log(JSON.stringify({ status: 'passed', checks: completed, database: versions }, null, 2));
} finally {
  await owner.db.auditEvent.deleteMany({ where: { jobId: leaseJobId } });
  await owner.db.processingAttempt.deleteMany({ where: { jobId: leaseJobId } });
  await owner.db.processingJob.deleteMany({ where: { id: leaseJobId } });
  // Only this run's random document fixtures: automatic search refresh now creates durable dependencies.
  const fixtureDocuments = [documentId, otherDocumentId];
  await owner.db.searchIndexState.deleteMany({ where: { documentId: { in: fixtureDocuments } } });
  const indexJobs = await owner.db.processingJob.findMany({
    where: {
      kind: 'search_indexing',
      OR: fixtureDocuments.map((id) => ({ options: { path: ['documentId'], equals: id } })),
    },
    select: { id: true },
  });
  const indexIds = indexJobs.map((job) => job.id);
  await owner.db.outboxDispatchRecord.deleteMany({ where: { jobId: { in: indexIds } } });
  await owner.db.processingAttempt.deleteMany({ where: { jobId: { in: indexIds } } });
  await owner.db.processingJob.deleteMany({ where: { id: { in: indexIds } } });
  await owner.db
    .$executeRaw`DELETE FROM search_embeddings e USING search_chunks c WHERE e."chunkId"=c.id AND e."organizationId"=c."organizationId" AND c."documentId" IN (${documentId}::uuid,${otherDocumentId}::uuid)`;
  await owner.db.searchChunk.deleteMany({ where: { documentId: { in: fixtureDocuments } } });
  await owner.db
    .$executeRaw`DELETE FROM search_embeddings WHERE "organizationId"=${LOCAL_ORGANIZATION_ID}::uuid AND "chunkId"=${chunkId}::uuid`;
  await owner.db.searchChunk.deleteMany({ where: { id: chunkId } });
  await owner.db.embeddingProfile.deleteMany({ where: { id: profileId } });
  await owner.db.extractionVersion.deleteMany({ where: { id: versionId } });
  await owner.db.invoice.deleteMany({ where: { id: invoiceId } });
  await owner.db.sourcePage.deleteMany({
    where: { documentId: { in: [documentId, otherDocumentId] } },
  });
  await owner.db.document.deleteMany({ where: { id: { in: [documentId, otherDocumentId] } } });
  await owner.db.organization.deleteMany({ where: { id: otherOrganizationId } });
  storage.close();
  await app.close();
  await owner.close();
}
