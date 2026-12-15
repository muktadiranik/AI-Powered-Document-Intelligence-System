import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { z } from 'zod';
import { backupKey, decryptTo, verifyManifest } from './crypto.js';
import { docker, pipeDocker } from './docker.js';
const path = resolve(process.argv[2] ?? '');
const key = backupKey(),
  signed = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8')) as {
    manifest: unknown;
    signature: string;
  };
verifyManifest(signed.manifest, signed.signature, key);
const encryption = z.object({
  iv: z.string().regex(/^[a-f0-9]{24}$/),
  tag: z.string().regex(/^[a-f0-9]{32}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const image = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const manifest = z
  .object({
    schemaVersion: z.literal('backup-1.0'),
    postgresImage: image,
    minioImage: image,
    helperImage: z.string().regex(/^redis:[\w.-]+@sha256:[a-f0-9]{64}$/),
    counts: z.record(z.string(), z.string()),
    files: z.object({ 'postgres.dump.enc': encryption, 'minio.tar.enc': encryption }),
  })
  .passthrough()
  .parse(signed.manifest);
const project = `docintel-restore-${randomUUID().replaceAll('-', '').slice(0, 12)}`;
assert.match(project, /^docintel-restore-[a-f0-9]{12}$/);
const environment = {
  ...process.env,
  RESTORE_POSTGRES_IMAGE: `${project}:postgres`,
  RESTORE_MINIO_IMAGE: `${project}:minio`,
};
const compose = (...args: string[]) =>
  docker(
    ['compose', '-p', project, '-f', 'infra/restore-drill.compose.yaml', ...args],
    environment,
  );
let created = false;
const tags: string[] = [];
let phase = 'create-isolated-project';
try {
  // Compose treats bare sha256 IDs as registry references; unique local tags retain the verified IDs.
  await docker(['image', 'tag', manifest.postgresImage, environment.RESTORE_POSTGRES_IMAGE]);
  tags.push(environment.RESTORE_POSTGRES_IMAGE);
  await docker(['image', 'tag', manifest.minioImage, environment.RESTORE_MINIO_IMAGE]);
  tags.push(environment.RESTORE_MINIO_IMAGE);
  created = true;
  await compose('create', 'postgres', 'minio');
  const minioId = await compose('ps', '--all', '-q', 'minio');
  const volume = await docker([
    'inspect',
    '--format',
    '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}',
    minioId,
  ]);
  if (!volume.startsWith(project + '_') || !/^[\w-]+$/.test(volume))
    throw Error('ISOLATED_RESTORE_VOLUME_REQUIRED');
  const archive = pipeDocker([
    'run',
    '--rm',
    '-i',
    '--network',
    'none',
    '--read-only',
    '--mount',
    `type=volume,src=${volume},dst=/data`,
    manifest.helperImage,
    'tar',
    '-x',
    '-C',
    '/data',
  ]);
  phase = 'restore-object-volume';
  await decryptTo(
    join(path, 'minio.tar.enc'),
    archive.child.stdin,
    key,
    manifest.files['minio.tar.enc'],
  );
  await archive.done;
  await compose('up', '-d', '--wait', '--wait-timeout', '120', 'postgres');
  phase = 'restore-postgresql';
  const restore = pipeDocker(
    [
      'compose',
      '-p',
      project,
      '-f',
      'infra/restore-drill.compose.yaml',
      'exec',
      '-T',
      'postgres',
      'pg_restore',
      '-U',
      'docintel_owner',
      '-d',
      'docintel',
      '--no-owner',
      '--clean',
      '--if-exists',
      '--exit-on-error',
    ],
    environment,
  );
  await decryptTo(
    join(path, 'postgres.dump.enc'),
    restore.child.stdin,
    key,
    manifest.files['postgres.dump.enc'],
  );
  await restore.done;
  await compose('start', 'minio');
  phase = 'verify-rows-and-object-hashes';
  const nodeImage = await docker([
    'inspect',
    '--format',
    '{{.Image}}',
    await docker(['compose', 'ps', '-q', 'api']),
  ]);
  assert.match(nodeImage, /^sha256:[a-f0-9]{64}$/);
  const env = {
    ...environment,
    DATABASE_URL: `postgresql://docintel_owner:${encodeURIComponent(process.env['POSTGRES_PASSWORD'] ?? '')}@postgres:5432/docintel`,
  };
  // Only private restore-network credentials enter this disposable verifier. None are command arguments.
  const script = await readFile('scripts/operations/restore-verify.mjs', 'utf8');
  let output = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      output = await docker(
        [
          'run',
          '--rm',
          '--network',
          `${project}_drill`,
          '-e',
          'DATABASE_URL',
          '-e',
          'S3_ACCESS_KEY',
          '-e',
          'S3_SECRET_KEY',
          '-e',
          'S3_BUCKET',
          nodeImage,
          'node',
          '--input-type=module',
          '-e',
          script,
        ],
        env,
      );
      break;
    } catch {
      if (attempt === 19) throw Error('RESTORE_VERIFICATION_FAILED');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const verified = z
    .object({
      counts: z.record(z.string(), z.string()),
      referencedObjectVersions: z.number(),
      verifiedHashes: z.number(),
    })
    .parse(JSON.parse(output));
  assert.deepEqual(verified.counts, manifest.counts);
  assert.equal(verified.referencedObjectVersions, verified.verifiedHashes);
  await writeFile(
    join(path, 'restore-report.json'),
    JSON.stringify(
      {
        schemaVersion: 'restore-1.0',
        at: new Date().toISOString(),
        isolatedProject: project,
        status: 'passed',
        ...verified,
        sourceUntouched: true,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(
    `Isolated restore verified: ${verified.verifiedHashes} object versions and ${Object.keys(verified.counts).length} table counts`,
  );
} catch (error) {
  await writeFile(
    join(path, 'restore-failure.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        phase,
        errorType: error instanceof Error ? error.name : 'unknown',
        code: error instanceof Error ? error.message : 'unknown',
        sourceUntouched: true,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  throw error;
} finally {
  if (created) await compose('down', '--volumes');
  if (tags.length) await docker(['image', 'rm', ...tags]);
}
