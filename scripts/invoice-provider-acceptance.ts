import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { createApp } from '../apps/api/src/app.js';
import {
  loadConfig,
  createDatabase,
  createRedis,
  createStorage,
  createLogger,
  AuthenticationService,
  DocumentService,
  JobService,
  PipelineService,
  UploadService,
  InvoiceExtractionService,
  inOrganization,
  GOOGLE_ISSUER,
} from '@docintel/business';
import { batchViewSchema, processingJobViewSchema } from '@docintel/contracts';
import { waitFor } from './test-helpers.js';

assert(
  process.env.RUN_LIVE_LLM === '1',
  'Set RUN_LIVE_LLM=1 explicitly; this test calls the configured invoice provider',
);
const base = loadConfig();
assert(
  base.LLM_PROVIDER === 'openai' ||
    (base.LLM_PROVIDER === 'groq' && base.LLM_GROQ_FREE_PLAN === 'true'),
  'Requires configured OpenAI or confirmed Groq Free Plan credentials and limits',
);
const provider = base.LLM_PROVIDER;
const owner = createDatabase(process.env.MIGRATION_DATABASE_URL!),
  database = createDatabase(base.DATABASE_URL),
  redis = createRedis(base.REDIS_URL),
  storage = createStorage(base);
const organizationId = randomUUID(),
  subject = `synthetic-${provider}-${randomUUID()}`;
const config = loadConfig({
  ...process.env,
  AUTH_MODE: 'google',
  NODE_ENV: 'test',
  GOOGLE_CLIENT_ID: '123456789-synthetic-provider-pipeline.apps.googleusercontent.com',
  GOOGLE_ORGANIZATION_ID: organizationId,
});
const keys = await generateKeyPair('RS256');
const pipeline = new PipelineService(database.db, config);
// Only this loopback fixture trusts locally signed Google credentials. Inference,
// storage, processing, queue dispatch and persistence are the real running services.
const app = createApp({
  config,
  logger: createLogger('invoice-provider-acceptance', 'silent'),
  checks: {},
  authentication: new AuthenticationService(config, database.db, {
    redis,
    googleKeys: createLocalJWKSet({ keys: [await exportJWK(keys.publicKey)] }),
  }),
  documents: new DocumentService(database.db),
  jobs: new JobService(database.db),
  pipeline,
  uploads: new UploadService(database.db, storage, config, pipeline),
  invoices: new InvoiceExtractionService(database.db, config),
});
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const address = server.address();
assert(address && typeof address !== 'string');
const apiBase = `http://127.0.0.1:${address.port}/api/v1`;
const token = await new SignJWT({ email: 'synthetic-provider@example.test', email_verified: true })
  .setProtectedHeader({ alg: 'RS256' })
  .setIssuer(GOOGLE_ISSUER)
  .setAudience(config.GOOGLE_CLIENT_ID)
  .setSubject(subject)
  .setIssuedAt()
  .setExpirationTime('15m')
  .sign(keys.privateKey);
const out = `test-results/${provider}/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(out, { recursive: true });
const startedAt = performance.now();
try {
  await owner.db.organization.create({
    data: { id: organizationId, name: `SYNTHETIC ${provider} pipeline acceptance` },
  });
  const user = await owner.db.user.create({
    data: { issuer: GOOGLE_ISSUER, subject, displayName: 'SYNTHETIC invoice provider user' },
  });
  await owner.db.membership.create({ data: { organizationId, userId: user.id, role: 'admin' } });
  async function api(path: string, init: RequestInit = {}) {
    const response = await fetch(`${apiBase}${path}`, {
      ...init,
      signal: AbortSignal.timeout(20000),
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...init.headers,
      },
    });
    const body = await response.json();
    assert(response.ok, `HTTP ${response.status} ${body?.error?.code ?? ''}`);
    return body;
  }
  const bytes = await readFile('tests/fixtures/digital-invoice.pdf');
  const batch = batchViewSchema.parse(
    await api('/upload-batches', {
      method: 'POST',
      headers: { 'idempotency-key': randomUUID() },
      body: JSON.stringify({
        files: [
          {
            clientId: randomUUID(),
            name: `SYNTHETIC-${provider}-invoice.pdf`,
            byteLength: bytes.length,
          },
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
    (job) => !['queued', 'running'].includes(job.status),
    120000,
  );
  assert.equal(source.status, 'succeeded');
  const key = randomUUID();
  const start = () =>
    api(`/documents/${file.id}/invoice-extractions`, {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: JSON.stringify({ sourceJobId: source.id }),
    });
  const extraction = await start();
  assert.equal((await start()).id, extraction.id);
  const job = await waitFor(
    () => api(`/invoice-extractions/${extraction.id}`),
    (value) => !['queued', 'running'].includes(value.status),
    120000,
  );
  const calls = await inOrganization(database.db, organizationId, (tx) =>
    tx.invoiceLlmCall.findMany({ where: { jobId: job.id } }),
  );
  await writeFile(
    `${out}/job.json`,
    JSON.stringify(
      {
        status: job.status,
        calls: calls.map((call) => ({
          status: call.status,
          errorCode: call.errorCode,
          provider: call.provider,
          model: call.model,
        })),
      },
      null,
      2,
    ),
  );
  assert.equal(job.status, 'succeeded');
  const invoices = await api(`/invoice-extractions/${job.id}/invoices`);
  assert.equal(invoices.length, 1);
  assert.equal(invoices[0].invoiceNumber, 'INV-0001');
  assert(invoices[0].fieldEvidence_extractionVersion.length > 0);
  assert(
    calls.length > 0 &&
      calls.every((call) => call.provider === provider && call.status === 'succeeded'),
  );
  await writeFile(
    `${out}/results.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        synthetic: true,
        liveProvider: provider,
        authentication:
          'controlled Google signature fixture on isolated loopback API; not live Google',
        organizationId,
        documentId: file.id,
        sourceJobId: source.id,
        extractionJobId: job.id,
        invoiceCount: invoices.length,
        evidenceCount: invoices[0].fieldEvidence_extractionVersion.length,
        providerCalls: calls.length,
        durationMs: performance.now() - startedAt,
        billedCostUsd: null,
        configuredFreePlan: config.LLM_GROQ_FREE_PLAN === 'true',
        configuredModel: config.LLM_MODEL,
        runBudgetUsd: config.LLM_RUN_BUDGET_USD,
        dailyBudgetUsd: config.LLM_DAILY_BUDGET_USD,
        spendingLimitsEnabled: config.LLM_SPENDING_LIMITS_ENABLED === 'true',
        chunkingVersion: config.LLM_CHUNKING_VERSION,
        checks: [
          'real PDF upload and MinIO',
          'Python digital extraction',
          'durable database outbox and BullMQ',
          `live ${provider} strict-schema extraction`,
          'Node evidence validation and immutable persistence',
          'idempotent extraction start',
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    `Live ${provider} pipeline passed: ${out}/results.json (synthetic fixture; not accuracy evaluation)`,
  );
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();
  redis.disconnect();
  storage.close();
  await database.close();
  await owner.close();
}
