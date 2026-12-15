import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { z } from 'zod';
import { backupKey, encryptTo, signManifest } from './crypto.js';
import { docker, pipeDocker, tableCounts } from './docker.js';

const args = process.argv.slice(2);
if (!args.includes('--quiesce-local-stack'))
  throw Error(
    'Backup requires --quiesce-local-stack; stops local writers briefly and always restarts them',
  );
const outIndex = args.indexOf('--output'),
  out = resolve(
    outIndex < 0
      ? `.cache/backups/${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
      : args[outIndex + 1]!,
  );
const key = backupKey();
await mkdir(out, { recursive: true, mode: 0o700 });
try {
  await stat(join(out, 'manifest.json'));
  throw Error('Backup output already exists');
} catch (e) {
  if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) throw e;
}
const manifest: Record<string, unknown> = {
  schemaVersion: 'backup-1.0',
  createdAt: new Date().toISOString(),
  encrypted: 'AES-256-GCM; HKDF separate manifest/data keys',
  objects: 'Quiescent MinIO volume with all original version IDs',
  files: {},
};
let stopped = false;
try {
  const minio = await docker(['compose', 'ps', '-q', 'minio']);
  const pg = await docker(['compose', 'ps', '-q', 'postgres']);
  const inspectSchema = z.object({
    Image: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    Mounts: z.array(
      z.object({ Type: z.string(), Name: z.string().optional(), Destination: z.string() }),
    ),
  });
  // Select only image/volume metadata: never serialize Config.Env.
  const inspect = async (id: string) =>
    inspectSchema.parse(
      JSON.parse(
        await docker([
          'inspect',
          '--format',
          '{"Image":{{json .Image}},"Mounts":{{json .Mounts}}}',
          id,
        ]),
      ),
    );
  const [s3, postgres] = await Promise.all([inspect(minio), inspect(pg)]);
  // A running container may reference a removed image after a rebuild. Refuse an unrestorable snapshot.
  await docker(['image', 'inspect', '--format', '{{.Id}}', s3.Image]);
  await docker(['image', 'inspect', '--format', '{{.Id}}', postgres.Image]);
  const volume = s3.Mounts.find((m) => m.Type === 'volume' && m.Destination === '/data')?.Name;
  if (!volume || !/^[a-zA-Z0-9_.-]+$/.test(volume)) throw Error('Expected named MinIO volume');
  const helper = (await readFile('compose.yaml', 'utf8')).match(
    /image: (redis:[^\s]+@sha256:[a-f0-9]{64})/,
  )?.[1];
  if (!helper) throw Error('Pinned local archive helper image required');
  manifest['postgresImage'] = postgres.Image;
  manifest['minioImage'] = s3.Image;
  manifest['helperImage'] = helper;
  stopped = true;
  await docker([
    'compose',
    'stop',
    '--timeout',
    '80',
    'api',
    'worker',
    'document-processor',
    'web',
  ]);
  await docker(['compose', 'stop', '--timeout', '30', 'minio']);
  manifest['counts'] = await tableCounts(process.env['MIGRATION_DATABASE_URL'] ?? '');
  const dump = pipeDocker([
    'compose',
    'exec',
    '-T',
    'postgres',
    'pg_dump',
    '-U',
    'docintel_owner',
    '-d',
    'docintel',
    '-Fc',
    '--no-owner',
  ]);
  const dumpInfo = await encryptTo(dump.child.stdout, join(out, 'postgres.dump.enc'), key);
  await dump.done;
  const objects = pipeDocker([
    'run',
    '--rm',
    '--network',
    'none',
    '--read-only',
    '--mount',
    `type=volume,src=${volume},dst=/data,readonly`,
    helper,
    'tar',
    '-c',
    '-C',
    '/data',
    '.',
  ]);
  const objectInfo = await encryptTo(objects.child.stdout, join(out, 'minio.tar.enc'), key);
  await objects.done;
  manifest['files'] = { 'postgres.dump.enc': dumpInfo, 'minio.tar.enc': objectInfo };
  manifest['finishedAt'] = new Date().toISOString();
  await writeFile(
    join(out, 'manifest.json'),
    JSON.stringify({ manifest, signature: signManifest(manifest, key) }, null, 2),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(`Encrypted backup: ${out}`);
} finally {
  if (stopped)
    await docker([
      'compose',
      'up',
      '-d',
      '--no-deps',
      '--wait',
      '--wait-timeout',
      '180',
      'minio',
      'document-processor',
      'api',
      'worker',
      'web',
    ]);
}
