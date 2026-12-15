import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
const execute = promisify(execFile),
  id = new Date().toISOString().replace(/[:.]/g, '-');
const out = resolve(`.cache/backups/drill-${id}`),
  keyFolder = resolve('.cache/backup-keys');
if (process.env['BACKUP_ENCRYPTION_KEY'] || process.env['BACKUP_ENCRYPTION_KEY_FILE'])
  throw Error(
    'The local drill generates its own test key; use ops:backup and ops:restore-drill for an operator key',
  );
await mkdir(keyFolder, { recursive: true, mode: 0o700 });
const key = randomBytes(32).toString('hex');
await writeFile(`${keyFolder}/${id}.hex`, key, { flag: 'wx', mode: 0o600 });
const env = { ...process.env, BACKUP_ENCRYPTION_KEY: key };
const started = new Date().toISOString(),
  begin = performance.now();
const run = async (script: string, args: string[]) => {
  try {
    return (
      await execute(process.execPath, ['--import', 'tsx', script, ...args], {
        env,
        timeout: 900000,
        maxBuffer: 2000000,
      })
    ).stdout;
  } catch {
    throw Error(
      `${script} failed; inspect the private backup directory and restore running services before retrying`,
    );
  }
};
await run('scripts/operations/backup.ts', ['--quiesce-local-stack', '--output', out]);
const backupMs = performance.now() - begin,
  restoreStart = performance.now();
await run('scripts/operations/restore.ts', [out]);
const restored = JSON.parse(await readFile(`${out}/restore-report.json`, 'utf8')) as Record<
  string,
  unknown
>;
await mkdir('test-results/operations', { recursive: true });
await writeFile(
  'test-results/operations/backup-drill.json',
  JSON.stringify(
    {
      schemaVersion: 'backup-drill-1.0',
      startedAt: started,
      finishedAt: new Date().toISOString(),
      backupMs,
      restoreMs: performance.now() - restoreStart,
      status: 'passed',
      ...restored,
      encryptedBackupDirectory: out,
      keyStoredSeparately: true,
      limitations: [
        'Local Docker/MinIO format-specific quiescent snapshot',
        'Not a production PITR/RPO/RTO measurement',
        'Windows filesystem ACLs and independent key escrow remain operator responsibilities',
      ],
    },
    null,
    2,
  ),
);
console.log(
  'Encrypted backup and isolated restore drill passed; key stored separately under .cache/backup-keys',
);
