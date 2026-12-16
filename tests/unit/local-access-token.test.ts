import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { jwtVerify } from 'jose';
import { createApp } from '../../apps/api/src/app.js';
import {
  AppError,
  AuthenticationService,
  DocumentService,
  JobService,
  createDatabase,
  createLogger,
  loadConfig,
} from '@docintel/business';
import type { Config } from '@docintel/business';
import {
  LOCAL_ORGANIZATION_ID,
  LOCAL_USERS,
  localAccessTokenResponseSchema,
} from '@docintel/contracts';
import { testEnvironment } from '../support/environment.js';

const code = 'test-only-independent-access-code-123456789';
const config = loadConfig({ ...testEnvironment, LOCAL_TOKEN_ACCESS_CODE: code });
const database = createDatabase(config.DATABASE_URL);
function setup(override: Partial<Config> = {}) {
  const settings = { ...config, ...override };
  const authentication = new AuthenticationService(settings, database.db);
  const app = createApp({
    config: settings,
    logger: createLogger('token-test', 'silent'),
    checks: {},
    authentication,
    documents: new DocumentService(database.db),
    jobs: new JobService(database.db),
  });
  return { app, authentication };
}
afterEach(() => vi.restoreAllMocks());
afterAll(() => database.close());
describe('local access-token routes', () => {
  it('returns public availability without exposing credentials and documents unauthenticated code exchange', async () => {
    const { app } = setup();
    const response = await request(app).get('/api/v1/auth/access-token');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      enabled: true,
      roles: ['viewer', 'reviewer', 'admin'],
      expiresIn: 900,
    });
    expect(response.headers['cache-control']).toContain('no-store');
    expect(JSON.stringify(response.body)).not.toContain(code);
    const spec = (await request(app).get('/api/v1/openapi.json')).body;
    expect(spec.paths['/api/v1/auth/access-token'].post.security).toEqual([]);
    expect(spec.paths['/api/v1/me'].get.security).toEqual([
      { bearerAuth: [] },
      { browserSession: [] },
      { browserSessionDevelopment: [] },
    ]);
  });
  it('signs a scoped, expiring token after checking current membership', async () => {
    const { app, authentication } = setup();
    const member = {
      userId: LOCAL_USERS.viewer,
      organizationId: LOCAL_ORGANIZATION_ID,
      role: 'viewer' as const,
      displayName: 'Local viewer',
    };
    const check = vi.spyOn(authentication, 'authenticate').mockResolvedValue(member);
    const response = await request(app)
      .post('/api/v1/auth/access-token')
      .send({ accessCode: code, role: 'viewer' });
    expect(response.status).toBe(200);
    const token = localAccessTokenResponseSchema.parse(response.body);
    const verified = await jwtVerify(
      token.accessToken,
      new TextEncoder().encode(config.LOCAL_AUTH_SECRET),
      { issuer: 'docintel-local', audience: config.OIDC_AUDIENCE },
    );
    expect(verified.payload.sub).toBe(LOCAL_USERS.viewer);
    expect(verified.payload['organizationId']).toBe(LOCAL_ORGANIZATION_ID);
    expect(verified.payload).not.toHaveProperty('role');
    expect(verified.payload.exp! - verified.payload.iat!).toBe(900);
    expect(token.expiresAt).toBe(new Date(verified.payload.exp! * 1000).toISOString());
    expect(token.identity).toEqual(member);
    expect(check).toHaveBeenCalledWith(`Bearer ${token.accessToken}`, undefined);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
  });
  it('rejects a wrong code before any membership lookup and does not echo credentials', async () => {
    const { app, authentication } = setup();
    const check = vi.spyOn(authentication, 'authenticate');
    const response = await request(app)
      .post('/api/v1/auth/access-token')
      .send({ accessCode: 'incorrect', role: 'admin' });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('INVALID_ACCESS_CODE');
    expect(check).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toMatch(/incorrect|test-only-independent/);
  });
  it.each([
    { role: 'owner' },
    { organizationId: crypto.randomUUID() },
    { userId: LOCAL_USERS.admin },
    { accessCode: '' },
  ])('rejects unsupported or privileged request fields %j', async (extra) => {
    const { app } = setup();
    expect(
      (
        await request(app)
          .post('/api/v1/auth/access-token')
          .send({ accessCode: code, ...extra })
      ).status,
    ).toBe(400);
  });
  it('does not return a token for revoked or absent memberships', async () => {
    const { app, authentication } = setup();
    vi.spyOn(authentication, 'authenticate').mockRejectedValue(
      new AppError(403, 'FORBIDDEN', 'Active organization membership is required'),
    );
    const response = await request(app)
      .post('/api/v1/auth/access-token')
      .send({ accessCode: code });
    expect(response.status).toBe(403);
    expect(response.body).not.toHaveProperty('accessToken');
  });
  it.each([
    { LOCAL_TOKEN_ACCESS_CODE: '' },
    { NODE_ENV: 'production' as const },
    { LOCAL_AUTH_ENABLED: 'false' as const },
    { AUTH_MODE: 'oidc' as const, OIDC_JWKS_URL: 'https://issuer.example/jwks' },
  ])('disables issuance outside the configured local flow %j', async (override) => {
    const { app } = setup(override);
    expect((await request(app).get('/api/v1/auth/access-token')).body.enabled).toBe(false);
    const response = await request(app)
      .post('/api/v1/auth/access-token')
      .send({ accessCode: code });
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('LOCAL_TOKEN_UNAVAILABLE');
  });
  it('rate limits failed attempts and keeps normal protected routes authenticated', async () => {
    const { app } = setup();
    for (let i = 0; i < 10; i++)
      expect(
        (await request(app).post('/api/v1/auth/access-token').send({ accessCode: 'wrong' })).status,
      ).toBe(401);
    const blocked = await request(app).post('/api/v1/auth/access-token').send({ accessCode: code });
    expect(blocked.status).toBe(429);
    expect(blocked.headers['cache-control']).toContain('no-store');
    expect((await request(app).get('/api/v1/me')).status).toBe(401);
  });
  it('retains CORS and JSON request limits on the issuing route', async () => {
    const { app } = setup();
    expect(
      (
        await request(app)
          .post('/api/v1/auth/access-token')
          .set('Origin', 'https://untrusted.example')
          .send({ accessCode: code })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/access-token')
          .send({ accessCode: 'x'.repeat(33000) })
      ).status,
    ).toBe(413);
  });
  it('validates a separate strong access code in configuration', () => {
    for (const value of ['short', config.LOCAL_AUTH_SECRET, 'x'.repeat(257)])
      expect(() => loadConfig({ ...testEnvironment, LOCAL_TOKEN_ACCESS_CODE: value })).toThrow();
  });
});
