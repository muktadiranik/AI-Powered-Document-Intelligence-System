import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app.js';
import { openApi, operations } from '../../apps/api/src/http-contracts.js';
import {
  AuthenticationService,
  DocumentService,
  JobService,
  InvoiceExtractionService,
  createDatabase,
  createLogger,
  loadConfig,
} from '@docintel/business';
import {
  searchRequestSchema,
  invoiceSummaryVersionSchema,
  LOCAL_ORGANIZATION_ID,
  LOCAL_USERS,
  publicJobSchema,
} from '@docintel/contracts';
import { embed } from '../../packages/business/src/search/embedding.js';
import { testEnvironment } from '../support/environment.js';
const config = loadConfig(testEnvironment),
  database = createDatabase(config.DATABASE_URL),
  authentication = new AuthenticationService(config, database.db),
  documents = new DocumentService(database.db);
const app = createApp({
  config,
  authentication,
  documents,
  jobs: new JobService(database.db),
  checks: {},
  logger: createLogger('test', 'silent'),
});
beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(authentication, 'authenticate').mockResolvedValue({
    userId: LOCAL_USERS.viewer,
    organizationId: LOCAL_ORGANIZATION_ID,
    role: 'viewer',
    displayName: 'Viewer',
  });
});
afterAll(() => database.close());
it('returns the shared durable receipt for invoice extraction before progress is fetched', async () => {
  vi.mocked(authentication.authenticate).mockResolvedValue({
    userId: LOCAL_USERS.reviewer,
    organizationId: LOCAL_ORGANIZATION_ID,
    role: 'reviewer',
    displayName: 'Reviewer',
  });
  const invoices = new InvoiceExtractionService(database.db, config);
  const receipt = {
    id: LOCAL_USERS.admin,
    status: 'queued',
    kind: 'invoice_extraction',
    errorCode: null,
  };
  vi.spyOn(invoices, 'start').mockResolvedValue(receipt as never);
  const fixtureApp = createApp({
    config,
    authentication,
    invoices,
    documents,
    jobs: new JobService(database.db),
    checks: {},
    logger: createLogger('receipt-test', 'silent'),
  });
  const result = await request(fixtureApp)
    .post(`/api/v1/documents/${LOCAL_ORGANIZATION_ID}/invoice-extractions`)
    .set('Idempotency-Key', LOCAL_USERS.admin)
    .send({ sourceJobId: LOCAL_USERS.viewer });
  expect(result.status).toBe(202);
  expect(publicJobSchema.parse(result.body)).toMatchObject(receipt);
  expect(result.body).not.toHaveProperty('progress');
  expect(result.headers.location).toBe(`/api/v1/jobs/${receipt.id}`);
});
it('represents absent invoice parties as null without accepting malformed populated names', () => {
  const missing = {
    id: LOCAL_ORGANIZATION_ID,
    version: 1,
    invoiceNumber: null,
    invoiceDate: null,
    currency: null,
    total: null,
    supplier: null,
    customer: null,
    completeness: 'partial',
    fields: {},
    grouping: {},
  };
  const result = invoiceSummaryVersionSchema.parse(missing);
  expect(result.customer).toBeNull();
  expect(result.supplier).toBeNull();
  expect(
    invoiceSummaryVersionSchema.safeParse({ ...missing, customer: { name: 123 } }).success,
  ).toBe(false);
});
it('rejects invalid response DTOs as server faults without leaking the payload', async () => {
  vi.spyOn(documents, 'list').mockResolvedValue([
    { id: 'not-a-uuid', name: 'SECRET', status: 'queued', createdAt: new Date() },
  ] as never);
  const result = await request(app).get('/api/v1/documents');
  expect(result.status).toBe(500);
  expect(result.body.error.code).toBe('INVALID_RESPONSE');
  expect(JSON.stringify(result.body)).not.toContain('SECRET');
});
it('documents every method/path with bearer security except the explicit local credential exchange', () => {
  const spec = openApi();
  const publicOperations = new Set([
    'get /auth/access-token',
    'post /auth/access-token',
    'get /auth/config',
    'post /auth/google/challenge',
    'post /auth/google/session',
    'get /auth/session',
    'post /auth/session/logout',
  ]);
  for (const operation of operations) {
    const path = `/api/v1${operation.path.replace(/:([a-zA-Z][a-zA-Z0-9]*)/g, '{$1}')}`;
    const route = spec.paths[path]?.[operation.method] as {
      security: unknown[];
      responses: Record<string, unknown>;
    };
    const isPublic = publicOperations.has(`${operation.method} ${operation.path}`);
    expect(operation.public ?? false).toBe(isPublic);
    expect(route.security).toEqual(
      isPublic
        ? []
        : [{ bearerAuth: [] }, { browserSession: [] }, { browserSessionDevelopment: [] }],
    );
    expect(route.responses['409']).toBeDefined();
  }
  expect(Object.keys(spec.paths).length).toBeGreaterThan(40);
});
it('bounds queries, decimal precision, date ranges, limits and extra fields', () => {
  for (const input of [
    { query: 'x'.repeat(501) },
    { query: '', mode: 'semantic' },
    { query: 'x', filters: { amountMin: 1 } },
    { filters: { dateFrom: '2025-02-30' } },
    { filters: { dateFrom: '2026-12-01', dateTo: '2025-01-01' } },
    { limit: 51 },
    { unexpected: true },
  ])
    expect(searchRequestSchema.safeParse(input).success).toBe(false);
  expect(
    searchRequestSchema.parse({ filters: { amountMin: '0.10', currency: 'USD' } }).filters
      .amountMin,
  ).toBe('0.10');
});
it('serves an OpenAPI artifact without authentication or secrets', async () => {
  const result = await request(app).get('/api/v1/openapi.json');
  expect(result.status).toBe(200);
  expect(result.body.openapi).toBe('3.1.0');
  expect(JSON.stringify(result.body)).not.toContain(config.LOCAL_AUTH_SECRET);
});
it('labels the deterministic fake embedding provider and refuses it in production', async () => {
  const fake = loadConfig({
    ...testEnvironment,
    EMBEDDING_PROVIDER: 'fake',
    EMBEDDING_DIMENSIONS: '32',
  });
  const [a, b] = await embed(fake, ['invoice supplier', 'supplier invoice']);
  expect(a).toEqual(b);
  expect(a).toHaveLength(32);
  expect(() =>
    loadConfig({ ...testEnvironment, NODE_ENV: 'production', EMBEDDING_PROVIDER: 'fake' }),
  ).toThrow('FAKE');
});
