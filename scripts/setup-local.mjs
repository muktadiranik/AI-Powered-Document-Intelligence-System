import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

if (existsSync('.env'))
  throw new Error('.env already exists; preserving it. Edit it explicitly if needed.');
const values = Object.fromEntries(
  readFileSync('.env.example', 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1).trim()];
    }),
);
// Explicit compatibility mode for deterministic, offline test suites only.
if (process.argv.includes('--local-auth')) {
  values.AUTH_MODE = 'local';
  values.LOCAL_AUTH_ENABLED = 'true';
}
for (const key of [
  'POSTGRES_PASSWORD',
  'APP_DB_PASSWORD',
  'DISPATCH_DB_PASSWORD',
  'REDIS_PASSWORD',
  'MINIO_ROOT_PASSWORD',
  'S3_SECRET_KEY',
  'LOCAL_AUTH_SECRET',
  'LOCAL_TOKEN_ACCESS_CODE',
  'PROCESSOR_SERVICE_TOKEN',
])
  values[key] = randomBytes(32).toString('hex');
values.DATABASE_URL = `postgresql://docintel_app:${values.APP_DB_PASSWORD}@127.0.0.1:${values.POSTGRES_PORT}/docintel`;
values.MIGRATION_DATABASE_URL = `postgresql://docintel_owner:${values.POSTGRES_PASSWORD}@127.0.0.1:${values.POSTGRES_PORT}/docintel`;
values.DISPATCH_DATABASE_URL = `postgresql://docintel_dispatcher:${values.DISPATCH_DB_PASSWORD}@127.0.0.1:${values.POSTGRES_PORT}/docintel`;
values.REDIS_URL = `redis://:${values.REDIS_PASSWORD}@127.0.0.1:${values.REDIS_PORT}`;
writeFileSync(
  '.env',
  Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n') + '\n',
  { mode: 0o600, flag: 'wx' },
);
console.log('Created .env with random credentials. No secrets were printed.');
