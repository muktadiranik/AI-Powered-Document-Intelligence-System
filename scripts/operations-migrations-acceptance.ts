import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { docker } from './operations/docker.js';

const project = `docintel-migration-${randomUUID().replaceAll('-', '').slice(0, 12)}`;
assert.match(project, /^docintel-migration-[a-f0-9]{12}$/);
const environment = {
  ...process.env,
  RESTORE_POSTGRES_IMAGE:
    'pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061',
  RESTORE_MINIO_IMAGE: 'docintel-minio:source-pinned',
  MIGRATION_DATABASE_URL: `postgresql://docintel_owner:${encodeURIComponent(process.env['POSTGRES_PASSWORD'] ?? '')}@postgres:5432/docintel`,
};
const compose = (...args: string[]) =>
  docker(
    ['compose', '-p', project, '-f', 'infra/restore-drill.compose.yaml', ...args],
    environment,
  );
try {
  await compose('up', '-d', '--wait', '--wait-timeout', '120', 'postgres');
  await docker(
    [
      'run',
      '--rm',
      '--network',
      `${project}_drill`,
      '-e',
      'MIGRATION_DATABASE_URL',
      'docintel-node:foundation',
      'npm',
      'run',
      'db:migrate',
    ],
    environment,
  );
  const count = Number(
    await compose(
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'docintel_owner',
      '-d',
      'docintel',
      '-At',
      '-c',
      'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    ),
  );
  const expected = (await readdir('prisma/migrations', { withFileTypes: true })).filter((d) =>
    d.isDirectory(),
  ).length;
  assert.equal(count, expected);
  assert.equal(
    await compose(
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'docintel_owner',
      '-d',
      'docintel',
      '-At',
      '-c',
      "SELECT count(*) FROM pg_extension WHERE extname='vector'",
    ),
    '1',
  );
  assert.equal(
    await compose(
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'docintel_owner',
      '-d',
      'docintel',
      '-At',
      '-c',
      "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('document_deletions','embedding_usage') AND rowsecurity",
    ),
    '2',
  );
  await mkdir('test-results/operations', { recursive: true });
  await writeFile(
    'test-results/operations/fresh-migrations.json',
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        freshDatabase: true,
        migrationsApplied: count,
        pgvector: true,
        operationalRls: true,
        sourceUntouched: true,
      },
      null,
      2,
    ),
  );
  console.log(
    `Fresh isolated database: ${count} migrations, pgvector and operational RLS verified`,
  );
} finally {
  // The random, asserted project owns only newly created drill volumes and exposes no host ports.
  await compose('down', '--volumes');
}
