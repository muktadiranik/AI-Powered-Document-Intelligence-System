import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import express from 'express';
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
  PublicApiService,
  SearchService,
  inOrganization,
  GOOGLE_ISSUER,
  GOOGLE_INVITATION_ISSUER,
} from '@docintel/business';

const base = loadConfig(),
  owner = createDatabase(process.env.MIGRATION_DATABASE_URL!),
  db = createDatabase(base.DATABASE_URL),
  redis = createRedis(base.REDIS_URL),
  storage = createStorage(base);
const runId = randomUUID(),
  org = randomUUID(),
  other = randomUUID(),
  subject = `synthetic-google-${runId}`,
  email = `synthetic-${runId}@gmail.com`;
const out = `test-results/google-auth/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(out, { recursive: true });
const wrapper = express(),
  server = createServer(wrapper);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
const config = loadConfig({
  ...process.env,
  NODE_ENV: 'test',
  AUTH_MODE: 'google',
  LOCAL_AUTH_ENABLED: 'false',
  GOOGLE_CLIENT_ID: '123456789-synthetic.apps.googleusercontent.com',
  GOOGLE_ORGANIZATION_ID: org,
  CORS_ORIGINS: origin,
});
const keys = await generateKeyPair('RS256'),
  publicKeys = createLocalJWKSet({
    keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'synthetic-acceptance' }],
  });
const sign = (nonce: string, uninvited = false) =>
  new SignJWT({
    email: uninvited ? `uninvited-${email}` : email,
    email_verified: true,
    nonce,
    role: 'admin',
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'synthetic-acceptance' })
    .setIssuer(GOOGLE_ISSUER)
    .setAudience(config.GOOGLE_CLIENT_ID)
    .setSubject(uninvited ? `uninvited-${subject}` : subject)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(keys.privateKey);
let userId = '';
try {
  await redis.connect();
  await owner.db.organization.createMany({
    data: [
      { id: org, name: `SYNTHETIC Google acceptance ${runId}` },
      { id: other, name: `SYNTHETIC foreign Google organization ${runId}` },
    ],
  });
  const user = await owner.db.user.create({
    data: {
      issuer: GOOGLE_INVITATION_ISSUER,
      subject: email,
      displayName: 'SYNTHETIC invited viewer',
    },
  });
  userId = user.id;
  await owner.db.membership.create({ data: { organizationId: org, userId, role: 'viewer' } });
  // These routes exist ONLY inside this standalone loopback test fixture. The
  // production API never serves test credentials or accepts configurable keys.
  wrapper.post('/__test/credential', express.json({ limit: '2kb' }), async (req, res) => {
    assert(typeof req.body.nonce === 'string' && req.body.nonce.length <= 200);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ credential: await sign(req.body.nonce, req.body.uninvited === true) });
  });
  wrapper.get('/__test/status', (_req, res) => res.json({ synthetic: true }));
  wrapper.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/health/')) return next();
    return express.static(resolve('apps/web/dist'))(req, res, () =>
      res.sendFile(resolve('apps/web/dist/index.html')),
    );
  });
  wrapper.use(
    createApp({
      config,
      logger: createLogger('google-acceptance', 'silent'),
      checks: {
        database: async () => {
          await db.db.$queryRaw`SELECT 1`;
        },
      },
      authentication: new AuthenticationService(config, db.db, { redis, googleKeys: publicKeys }),
      documents: new DocumentService(db.db),
      jobs: new JobService(db.db),
      publicApi: new PublicApiService(db.db, storage),
      search: new SearchService(db.db, config, storage),
    }),
  );
  const post = async (path: string, body: unknown) =>
    fetch(`${origin}/api/v1${path}`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const c = (await post('/auth/google/challenge', {}).then((r) => r.json())) as {
    nonce: string;
    challengeId: string;
  };
  const ttl = await redis.ttl(`auth:google:${c.challengeId}`);
  assert(ttl > 0 && ttl <= 300);
  const wrongScope = await inOrganization(
    db.db,
    other,
    (tx) =>
      tx.$queryRaw<
        { id: string | null }[]
      >`SELECT claim_google_invitation(${org}::uuid,${email},${subject})::text AS id`,
  );
  assert.equal(wrongScope[0]?.id, null);
  const credential = await sign(c.nonce),
    login = await post('/auth/google/session', { credential, challengeId: c.challengeId });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).identity.role, 'viewer');
  assert.equal(
    (await post('/auth/google/session', { credential, challengeId: c.challengeId })).status,
    401,
  );
  const bound = await owner.db.user.findUniqueOrThrow({ where: { id: userId } });
  const expired = (await post('/auth/google/challenge', {}).then((r) => r.json())) as {
    nonce: string;
    challengeId: string;
  };
  await redis.pexpire(`auth:google:${expired.challengeId}`, 1);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    (
      await post('/auth/google/session', {
        credential: await sign(expired.nonce),
        challengeId: expired.challengeId,
      })
    ).status,
    401,
  );
  assert.equal(bound.issuer, GOOGLE_ISSUER);
  assert.equal(bound.subject, subject);
  assert.equal(
    await owner.db.auditEvent.count({
      where: { organizationId: org, action: 'google_invitation_accepted' },
    }),
    1,
  );
  await assert.rejects(
    inOrganization(db.db, org, (tx) =>
      tx.user.update({ where: { id: userId }, data: { displayName: 'must-not-update' } }),
    ),
  );
  const get = (path: string, organizationId = org) =>
    fetch(`${origin}/api/v1${path}`, {
      headers: { Authorization: `Bearer ${credential}`, 'X-Organization-Id': organizationId },
    });
  assert.equal((await get('/me', other)).status, 403);
  await owner.db.membership.update({
    where: { organizationId_userId: { organizationId: org, userId } },
    data: { revokedAt: new Date() },
  });
  assert.equal((await get('/me')).status, 403);
  await owner.db.membership.update({
    where: { organizationId_userId: { organizationId: org, userId } },
    data: { revokedAt: null },
  });
  const browserCode = await new Promise<number>((resolveCode) => {
    const child = spawn(
      process.execPath,
      [
        'node_modules/@playwright/test/cli.js',
        'test',
        'tests/e2e/google-auth.spec.ts',
        '--reporter=list,json',
      ],
      {
        env: {
          ...process.env,
          WEB_PORT: String(address.port),
          GOOGLE_AUTH_FIXTURE: '1',
          PLAYWRIGHT_JSON_OUTPUT_FILE: `${out}/browser.json`,
        },
        stdio: 'inherit',
      },
    );
    child.on('error', () => resolveCode(1));
    child.on('close', (code) => resolveCode(code ?? 1));
  });
  assert.equal(browserCode, 0, 'Controlled Google browser flow failed');
  await writeFile(
    `${out}/results.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        syntheticProvider: true,
        liveGoogle: false,
        organizationId: org,
        checks: [
          'RS256 verification with explicitly local test issuer keys',
          'real Redis nonce consumption/replay rejection',
          'real database invitation binding and immutable audit',
          'app role cannot directly update users',
          'organization isolation and immediate membership revocation',
          'browser login/logout/reload and uninvited-account rejection',
        ],
      },
      null,
      2,
    ),
  );
  console.log(`Controlled Google authentication passed: ${out}/results.json (not live Google)`);
} catch (error) {
  await writeFile(
    `${out}/results.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'failed',
        syntheticProvider: true,
        liveGoogle: false,
        error: error instanceof Error ? error.name : 'unknown',
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await new Promise<void>((r) => server.close(() => r()));
  server.closeAllConnections();
  redis.disconnect();
  storage.close();
  await db.close();
  await owner.close();
}
