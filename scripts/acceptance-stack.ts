import 'dotenv/config';
import assert from 'node:assert/strict';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { cpus, totalmem, platform, release } from 'node:os';
import { createDatabase, createRedis, loadConfig } from '@docintel/business';
import { docker } from './operations/docker.js';
const config = loadConfig(),
  db = createDatabase(process.env['MIGRATION_DATABASE_URL']!),
  redis = createRedis(config.REDIS_URL);
try {
  await redis.connect();
  assert.equal(await redis.ping(), 'PONG');
  const pg = await db.db.$queryRaw<
    { postgres: string; pgvector: string; cosineSelfDistance: number }[]
  >`SELECT current_setting('server_version') AS postgres,(SELECT extversion FROM pg_extension WHERE extname='vector') AS pgvector,('[1,0]'::vector <=> '[1,0]'::vector)::float8 AS "cosineSelfDistance"`;
  assert.equal(pg[0]!.cosineSelfDistance, 0);
  const info = await redis.info('server');
  const migrations = await db.db.$queryRaw<
    { applied: number }[]
  >`SELECT count(DISTINCT migration_name)::int AS applied FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  const code =
    "import os,sys,json,importlib.metadata as m;print(json.dumps({'python':sys.version.split()[0],'packages':{k:m.version(k) for k in ['fastapi','pdfplumber','pypdfium2','pandas','openpyxl','xlrd']},'databaseCredentialPresent':any(os.getenv(k) for k in ['DATABASE_URL','MIGRATION_DATABASE_URL','POSTGRES_PASSWORD']),'providerCredentialPresent':any(os.getenv(k) for k in ['LLM_API_KEY','EMBEDDING_API_KEY'])}))";
  const processor = JSON.parse(
    await docker(['compose', 'exec', '-T', 'document-processor', 'python', '-c', code]),
  ) as { databaseCredentialPresent: boolean; providerCredentialPresent: boolean };
  assert.equal(processor.databaseCredentialPresent, false);
  assert.equal(processor.providerCredentialPresent, false);
  const manifests = await Promise.all(
    ['apps/web/package.json', 'apps/api/package.json', 'apps/worker/package.json'].map(
      async (p) =>
        JSON.parse(await readFile(p, 'utf8')) as {
          name: string;
          dependencies: Record<string, string>;
        },
    ),
  );
  const readiness: Record<string, number> = {};
  for (const [name, url] of Object.entries({
    api: `http://127.0.0.1:${config.API_PORT}/health/ready`,
    worker: `http://127.0.0.1:${config.WORKER_PORT}/health/ready`,
    webProxy: `http://127.0.0.1:${process.env['WEB_PORT'] ?? '15173'}/health/ready`,
  })) {
    readiness[name] = (await fetch(url)).status;
    assert.equal(readiness[name], 200);
  }
  await mkdir('test-results/acceptance', { recursive: true });
  await writeFile(
    'test-results/acceptance/stack.json',
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        host: {
          node: process.version,
          platform: platform(),
          release: release(),
          cpu: cpus()[0]?.model,
          logicalCpus: cpus().length,
          ramBytes: totalmem(),
        },
        pg,
        redisVersion: /redis_version:([^\r\n]+)/.exec(info)?.[1],
        migrations,
        processor,
        manifests,
        readiness,
        liveProvider: {
          status: 'blocked',
          reason: 'No credentials configured; user requested blocked reporting',
        },
      },
      null,
      2,
    ),
  );
  console.log(
    'Actual PostgreSQL/pgvector, Redis, private Python environment and API/proxy readiness verified: test-results/acceptance/stack.json',
  );
} finally {
  redis.disconnect();
  await db.close();
}
