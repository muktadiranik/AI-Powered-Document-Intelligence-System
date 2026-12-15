import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createDatabase } from '@docintel/business';
export const execute = promisify(execFile);
export async function docker(args: string[], environment = process.env) {
  try {
    return (
      await execute('docker', args, { env: environment, timeout: 180000, maxBuffer: 3000000 })
    ).stdout.trim();
  } catch {
    throw Error(`DOCKER_OPERATION_FAILED: ${args[0]}`);
  }
}
/** Binary stdout/stdin never passes through a PowerShell text pipeline. */
export function pipeDocker(args: string[], environment = process.env) {
  const child = spawn('docker', args, {
    env: environment,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  // Do not forward raw database errors or container credentials into application logs.
  child.stderr.resume();
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(Error('DOCKER_SPAWN_FAILED')));
    child.once('exit', (code) => (code === 0 ? resolve() : reject(Error('DOCKER_STREAM_FAILED'))));
  });
  void done.catch(() => undefined);
  return { child, done };
}
export async function tableCounts(url: string) {
  const db = createDatabase(url);
  try {
    const tables = await db.db.$queryRaw<
      { tablename: string }[]
    >`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`;
    const counts: Record<string, string> = {};
    for (const { tablename } of tables) {
      if (!/^[a-z_]+$/.test(tablename)) throw Error('UNEXPECTED_SCHEMA_NAME');
      // Identifiers cannot be parameters; these come only from the checked pg_catalog allowlist.
      const rows = await db.db.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM public."${tablename}"`,
      );
      counts[tablename] = rows[0]!.n.toString();
    }
    return counts;
  } finally {
    await db.close();
  }
}
