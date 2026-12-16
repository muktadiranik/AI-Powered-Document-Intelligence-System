import { beforeAll, afterAll, afterEach, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../apps/api/src/app.js';
import {
  createDatabase,
  loadConfig,
  AuthenticationService,
  GoogleMembershipRepository,
  createLogger,
  DocumentService,
  JobService,
} from '@docintel/business';
import type { GoogleAuthenticationOptions } from '@docintel/business';
import { LOCAL_ORGANIZATION_ID } from '@docintel/contracts';
import { testEnvironment } from '../support/environment.js';
const config = loadConfig({
  ...testEnvironment,
  AUTH_MODE: 'google',
  GOOGLE_CLIENT_ID: '123456789-synthetic.apps.googleusercontent.com',
});
const database = createDatabase(config.DATABASE_URL);
let keys: Awaited<ReturnType<typeof generateKeyPair>>,
  verifyKeys: ReturnType<typeof createLocalJWKSet>;
beforeAll(async () => {
  keys = await generateKeyPair('RS256');
  verifyKeys = createLocalJWKSet({
    keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'synthetic' }],
  });
});
afterAll(() => database.close());
afterEach(() => vi.restoreAllMocks());
function setup() {
  const storage = new Map<string, string>();
  const redis = {
    status: 'ready',
    connect: vi.fn(),
    set: vi.fn(async (k: string, v: string) => {
      storage.set(k, v);
      return 'OK';
    }),
    getdel: vi.fn(async (k: string) => {
      const v = storage.get(k) ?? null;
      storage.delete(k);
      return v;
    }),
  };
  const members = new GoogleMembershipRepository(database.db);
  const member = {
    id: randomUUID(),
    organizationId: LOCAL_ORGANIZATION_ID,
    userId: randomUUID(),
    role: 'viewer' as const,
    createdAt: new Date(),
    revokedAt: null,
    user: { id: randomUUID(), displayName: 'Synthetic viewer' },
  };
  vi.spyOn(members, 'find').mockResolvedValue(member);
  vi.spyOn(members, 'claim').mockResolvedValue(member);
  const authentication = new AuthenticationService(config, database.db, {
    googleKeys: verifyKeys,
    memberships: members,
    redis: redis as unknown as NonNullable<GoogleAuthenticationOptions['redis']>,
  });
  const app = createApp({
    config,
    authentication,
    logger: createLogger('google-test', 'silent'),
    checks: {},
    documents: new DocumentService(database.db),
    jobs: new JobService(database.db),
  });
  const challenge = async () => {
    const r = await request(app)
      .post('/api/v1/auth/google/challenge')
      .set('Origin', config.corsOrigins[0]!)
      .send({});
    expect(r.status).toBe(200);
    return r.body as { nonce: string; challengeId: string };
  };
  const token = async (nonce: string, claims: Record<string, unknown> = {}) =>
    new SignJWT({
      email: 'synthetic@gmail.com',
      email_verified: true,
      nonce,
      role: 'admin',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'synthetic' })
      .setIssuer('https://accounts.google.com')
      .setSubject('synthetic-google-subject')
      .setAudience(config.GOOGLE_CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(keys.privateKey);
  const signIn = (credential: string, challengeId: string) =>
    request(app)
      .post('/api/v1/auth/google/session')
      .set('Origin', config.corsOrigins[0]!)
      .send({ credential, challengeId });
  return { app, redis, storage, members, member, authentication, challenge, token, signIn };
}
describe('Google authentication boundaries (locally signed provider fixtures, not live Google)', () => {
  it.each(['expired', 'issuer', 'signature', 'algorithm', 'lifetime'])(
    'rejects %s credentials before membership lookup',
    async (kind) => {
      const s = setup(),
        c = await s.challenge(),
        now = Math.floor(Date.now() / 1000);
      const other = kind === 'signature' ? await generateKeyPair('RS256') : keys;
      const jwt = await new SignJWT({
        email: 'synthetic@gmail.com',
        email_verified: true,
        nonce: c.nonce,
      })
        .setProtectedHeader({ alg: kind === 'algorithm' ? 'HS256' : 'RS256', kid: 'synthetic' })
        .setSubject('synthetic-google-subject')
        .setIssuer(kind === 'issuer' ? 'https://evil.example' : 'https://accounts.google.com')
        .setAudience(config.GOOGLE_CLIENT_ID)
        .setIssuedAt(kind === 'expired' ? now - 7200 : now)
        .setExpirationTime(
          kind === 'expired' ? now - 3600 : now + (kind === 'lifetime' ? 7200 : 3600),
        )
        .sign(
          kind === 'algorithm'
            ? new TextEncoder().encode(testEnvironment.LOCAL_AUTH_SECRET)
            : other.privateKey,
        );
      expect((await s.signIn(jwt, c.challengeId)).status).toBe(401);
      expect(s.members.find).not.toHaveBeenCalled();
    },
  );
  it('exposes only public Google configuration and disables the local token issuer', async () => {
    const s = setup(),
      r = await request(s.app).get('/api/v1/auth/config');
    expect(r.body).toEqual({
      mode: 'google',
      enabled: true,
      googleClientId: config.GOOGLE_CLIENT_ID,
      defaultOrganizationId: LOCAL_ORGANIZATION_ID,
    });
    expect(
      (await request(s.app).post('/api/v1/auth/access-token').send({ accessCode: 'anything' }))
        .status,
    ).toBe(404);
  });
  it('verifies signature and browser nonce, uses DB role, and prevents replay', async () => {
    const s = setup(),
      c = await s.challenge(),
      credential = await s.token(c.nonce);
    const r = await s.signIn(credential, c.challengeId);
    expect(r.status).toBe(200);
    expect(r.body.identity.role).toBe('viewer');
    expect(r.body).not.toHaveProperty('accessToken');
    expect(Date.parse(r.body.expiresAt) - Date.now()).toBeLessThanOrEqual(900000);
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect((await s.signIn(credential, c.challengeId)).status).toBe(401);
    expect(s.redis.set).toHaveBeenCalledWith(
      expect.any(String),
      expect.not.stringContaining(c.nonce),
      'EX',
      300,
      'NX',
    );
  });
  it('requires an allowed browser origin and rejects role or organization injection', async () => {
    const s = setup();
    expect((await request(s.app).post('/api/v1/auth/google/challenge').send({})).status).toBe(403);
    expect(
      (
        await request(s.app)
          .post('/api/v1/auth/google/challenge')
          .set('Origin', 'https://evil.example')
          .send({})
      ).status,
    ).toBe(403);
    const c = await s.challenge();
    expect(
      (
        await request(s.app)
          .post('/api/v1/auth/google/session')
          .set('Origin', config.corsOrigins[0]!)
          .send({ credential: await s.token(c.nonce), challengeId: c.challengeId, role: 'admin' })
      ).status,
    ).toBe(400);
  });
  it('rejects an incorrect nonce, absent challenge, and tokens for another client', async () => {
    const s = setup(),
      c = await s.challenge();
    expect((await s.signIn(await s.token('wrong'), c.challengeId)).status).toBe(401);
    expect((await s.signIn(await s.token(c.nonce), randomUUID())).status).toBe(401);
    const other = await s.challenge();
    const jwt = await new SignJWT({
      email: 'synthetic@gmail.com',
      email_verified: true,
      nonce: other.nonce,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'synthetic' })
      .setSubject('synthetic')
      .setIssuer('https://accounts.google.com')
      .setAudience('wrong-client')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(keys.privateKey);
    expect((await s.signIn(jwt, other.challengeId)).status).toBe(401);
  });
  it.each([{ email_verified: false }, { azp: 'another-client' }, { email: 'not-an-email' }])(
    'rejects unsupported Google claims %j',
    async (claims) => {
      const s = setup(),
        c = await s.challenge();
      expect((await s.signIn(await s.token(c.nonce, claims), c.challengeId)).status).toBe(401);
    },
  );
  it('binds an invitation only for an authoritative Google email, never automatically enrolls others', async () => {
    const s = setup();
    vi.mocked(s.members.find).mockResolvedValue(null);
    let c = await s.challenge();
    expect((await s.signIn(await s.token(c.nonce), c.challengeId)).status).toBe(200);
    expect(s.members.claim).toHaveBeenCalledWith(
      LOCAL_ORGANIZATION_ID,
      'synthetic@gmail.com',
      'synthetic-google-subject',
      expect.any(String),
    );
    vi.mocked(s.members.claim).mockClear();
    c = await s.challenge();
    expect(
      (
        await s.signIn(
          await s.token(c.nonce, { email: 'synthetic@third-party.example' }),
          c.challengeId,
        )
      ).status,
    ).toBe(403);
    expect(s.members.claim).not.toHaveBeenCalled();
    vi.mocked(s.members.claim).mockResolvedValue(null);
    c = await s.challenge();
    expect((await s.signIn(await s.token(c.nonce), c.challengeId)).status).toBe(403);
  });
  it('checks current membership for every API request and isolates organizations', async () => {
    const s = setup(),
      jwt = await s.token('already-used-nonce');
    expect(
      (await request(s.app).get('/api/v1/me').set('Authorization', `Bearer ${jwt}`)).body.role,
    ).toBe('viewer');
    vi.mocked(s.members.find).mockResolvedValue(null);
    expect(
      (await request(s.app).get('/api/v1/me').set('Authorization', `Bearer ${jwt}`)).status,
    ).toBe(403);
    const other = randomUUID();
    expect(
      (
        await request(s.app)
          .get('/api/v1/me')
          .set('Authorization', `Bearer ${jwt}`)
          .set('X-Organization-Id', other)
      ).status,
    ).toBe(403);
    expect(s.members.find).toHaveBeenLastCalledWith(other, 'synthetic-google-subject');
  });
  it('fails closed when Redis is unavailable', async () => {
    const s = setup();
    s.redis.set.mockRejectedValue(new Error('offline'));
    expect(
      (
        await request(s.app)
          .post('/api/v1/auth/google/challenge')
          .set('Origin', config.corsOrigins[0]!)
          .send({})
      ).status,
    ).toBe(503);
  });
});
