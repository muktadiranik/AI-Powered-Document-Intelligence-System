import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import {
  batchViewSchema,
  processingJobViewSchema,
  LOCAL_ORGANIZATION_ID,
} from '@docintel/contracts';
import { createDatabase, loadConfig, ApiWorkService, inOrganization } from '@docintel/business';
import { testToken, waitFor } from './test-helpers.js';
import { docker } from './operations/docker.js';
const config = loadConfig(),
  db = createDatabase(config.DATABASE_URL),
  work = new ApiWorkService(db.db),
  org = LOCAL_ORGANIZATION_ID;
const output = `test-results/index-handoff/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(output, { recursive: true });
async function api(path: string, init: RequestInit = {}) {
  const r = await fetch(`http://127.0.0.1:${config.API_PORT}/api/v1${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, 'reviewer')}`,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
      ...init.headers,
    },
  });
  assert(r.ok, `${path}: ${r.status}`);
  return r.json() as Promise<unknown>;
}
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
let stopped = false;
try {
  const bytes = await readFile('tests/fixtures/digital-invoice.pdf');
  const batch = batchViewSchema.parse(
    await api(
      '/upload-batches',
      post({
        files: [
          {
            clientId: randomUUID(),
            name: `Index handoff ${randomUUID()}.pdf`,
            byteLength: bytes.length,
          },
        ],
      }),
    ),
  );
  const doc = batch.files[0]!;
  await api(`/documents/${doc.id}/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes,
  });
  await waitFor(
    async () => processingJobViewSchema.parse(await api(`/jobs/${doc.currentJobId}`)),
    (j) => j.status === 'succeeded',
    120000,
  );
  await waitFor(
    async () =>
      (await api(`/documents/${doc.id}/index`)) as {
        status: string;
        revision: number;
        indexedRevision: number;
      },
    (s) => s.status === 'ready' && s.revision === s.indexedRevision,
    90000,
  );
  stopped = true;
  await docker(['compose', 'stop', '--timeout', '75', 'worker']);
  await api(
    `/documents/${doc.id}/reindex`,
    post({ reason: 'Deterministic stale-revision handoff regression' }),
  );
  const state = await inOrganization(db.db, org, (tx) =>
    tx.searchIndexState.findUniqueOrThrow({ where: { documentId: doc.id } }),
  );
  assert(state.pendingJobId);
  const job = await inOrganization(db.db, org, (tx) =>
    tx.processingJob.findUniqueOrThrow({ where: { id: state.pendingJobId! } }),
  );
  const task = {
    contractVersion: 'api-work-1.0' as const,
    organizationId: org,
    jobId: job.id,
    requestId: job.requestId,
    generation: job.attemptCount,
  };
  const claim = await work.claim(task);
  assert(claim);
  // Controlled old snapshot, then a real overlapping uncommitted refresh. The
  // follow-up worker still indexes actual S3 artifacts without mocked payloads.
  await inOrganization(db.db, org, (tx) =>
    tx.searchIndexState.update({
      where: { documentId: doc.id },
      data: { indexedRevision: state.revision },
    }),
  );
  let unlock!: () => void, locked!: () => void;
  const release = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const acquired = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const refresh = inOrganization(db.db, org, async (tx) => {
    await tx.searchIndexState.update({
      where: { documentId: doc.id },
      data: { revision: { increment: 1 }, status: 'queued' },
    });
    locked();
    await release;
  });
  await acquired;
  let finished = false;
  const finishing = work.finish(task, claim.token, claim.number).then(() => {
    finished = true;
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(finished, false, 'Completion must wait for the uncommitted refresh row');
  } finally {
    unlock();
    await Promise.all([refresh, finishing]);
  }
  const handoff = await inOrganization(db.db, org, (tx) =>
    tx.searchIndexState.findUniqueOrThrow({ where: { documentId: doc.id } }),
  );
  assert(handoff.pendingJobId && handoff.pendingJobId !== job.id);
  const dispatch = await inOrganization(db.db, org, (tx) =>
    tx.outboxDispatchRecord.findFirst({
      where: { jobId: handoff.pendingJobId!, deliveredAt: null },
    }),
  );
  assert(dispatch);
  await work.finish(task, claim.token, claim.number);
  assert.equal(
    (
      await inOrganization(db.db, org, (tx) =>
        tx.searchIndexState.findUniqueOrThrow({ where: { documentId: doc.id } }),
      )
    ).pendingJobId,
    handoff.pendingJobId,
  );
  await docker(['compose', 'start', 'worker']);
  stopped = false;
  const ready = await waitFor(
    async () =>
      (await api(`/documents/${doc.id}/index`)) as {
        status: string;
        revision: number;
        indexedRevision: number;
      },
    (s) => s.status === 'ready' && s.revision === s.indexedRevision,
    120000,
  );
  await writeFile(
    `${output}/results.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        controlledStaleRevision: true,
        overlappingUncommittedRefresh: true,
        actualSourceDocument: doc.id,
        retiredJob: job.id,
        followupJob: handoff.pendingJobId,
        durableOutbox: true,
        duplicateFinishIdempotent: true,
        ready,
      },
      null,
      2,
    ),
  );
  console.log(`Index revision handoff passed: ${output}/results.json`);
} catch (error) {
  await writeFile(
    `${output}/results.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'failed',
        errorType: error instanceof Error ? error.name : 'unknown',
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  if (stopped) await docker(['compose', 'start', 'worker']);
  await db.close();
}
