import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { createApp } from '../../apps/api/src/app.js';
import {
  AuthenticationService,
  DocumentService,
  JobService,
  createDatabase,
  createLogger,
  loadConfig,
} from '@docintel/business';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS } from '@docintel/contracts';
import { testEnvironment } from '../support/environment.js';

const config = loadConfig(testEnvironment);
const database = createDatabase(config.DATABASE_URL);
const authentication = new AuthenticationService(config, database.db);
const documents = new DocumentService(database.db);
const jobs = new JobService(database.db);
const app = createApp({
  config,
  logger: createLogger('test', 'silent'),
  authentication,
  documents,
  jobs,
  checks: {
    database: async () => {
      throw new Error('offline');
    },
  },
});
beforeEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await database.close();
});
describe('API boundary', () => {
  it('separates live and ready endpoints', async () => {
    expect((await request(app).get('/health/live')).status).toBe(200);
    expect((await request(app).get('/health/ready')).status).toBe(503);
  });
  it('requires bearer authentication', async () => {
    expect((await request(app).get('/api/v1/me')).status).toBe(401);
  });
  it('rejects expired signed JWTs before persistence is queried', async () => {
    const token = await new SignJWT({ organizationId: LOCAL_ORGANIZATION_ID })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('docintel-local')
      .setAudience(config.OIDC_AUDIENCE)
      .setSubject(LOCAL_USERS.reviewer)
      .setExpirationTime(1)
      .sign(new TextEncoder().encode(config.LOCAL_AUTH_SECRET));
    expect(
      (await request(app).get('/api/v1/me').set('authorization', `Bearer ${token}`)).status,
    ).toBe(401);
  });
  it('requires an exp and iat, rejects excessive lifetime, and never authenticates cookies', async () => {
    for (const mode of ['no_exp', 'long']) {
      let jwt = new SignJWT({ organizationId: LOCAL_ORGANIZATION_ID })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer('docintel-local')
        .setAudience(config.OIDC_AUDIENCE)
        .setSubject(LOCAL_USERS.reviewer)
        .setIssuedAt();
      if (mode === 'long') jwt = jwt.setExpirationTime('2h');
      const token = await jwt.sign(new TextEncoder().encode(config.LOCAL_AUTH_SECRET));
      expect(
        (await request(app).get('/api/v1/me').set('authorization', `Bearer ${token}`)).status,
      ).toBe(401);
    }
    expect(
      (await request(app).get('/api/v1/me').set('Cookie', 'access_token=not-a-session')).status,
    ).toBe(401);
    const publicResponse = await request(app).get('/health/live');
    expect(publicResponse.headers['set-cookie']).toBeUndefined();
    expect(publicResponse.headers['x-content-type-options']).toBe('nosniff');
  });
  it('rejects disallowed CORS origins', async () => {
    expect(
      (await request(app).get('/health/live').set('Origin', 'https://untrusted.example')).status,
    ).toBe(403);
  });
  it('responds to allowed preflight explicitly', async () => {
    const response = await request(app)
      .options('/api/v1/me')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });
  it('limits JSON size and handles malformed JSON centrally', async () => {
    expect(
      (
        await request(app)
          .post('/api/v1/system/checks')
          .send({ value: 'x'.repeat(33000) })
      ).status,
    ).toBe(413);
    expect(
      (
        await request(app)
          .post('/api/v1/system/checks')
          .set('Content-Type', 'application/json')
          .send('{')
      ).status,
    ).toBe(400);
  });
  it('enforces roles independently of request bodies', async () => {
    vi.spyOn(authentication, 'authenticate').mockResolvedValue({
      userId: LOCAL_USERS.viewer,
      organizationId: LOCAL_ORGANIZATION_ID,
      role: 'viewer',
      displayName: 'Viewer',
    });
    expect((await request(app).post('/api/v1/system/checks').send({})).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/foundation')).status).toBe(403);
  });
  it('validates route input and emits a safe correlation ID', async () => {
    vi.spyOn(authentication, 'authenticate').mockResolvedValue({
      userId: LOCAL_USERS.reviewer,
      organizationId: LOCAL_ORGANIZATION_ID,
      role: 'reviewer',
      displayName: 'Reviewer',
    });
    const response = await request(app)
      .post('/api/v1/system/checks')
      .set('Idempotency-Key', randomUUID())
      .send({ unexpected: 'value' });
    expect(response.status).toBe(400);
    expect(response.body.error.requestId).toMatch(/^[a-f0-9-]{36}$/);
    expect(response.body.error).not.toHaveProperty('stack');
    expect((await request(app).get('/api/v1/documents?limit=1000000')).status).toBe(400);
  });
});
