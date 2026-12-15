import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';

const source = readFileSync('.env', 'utf8');
const values = parse(source);
if (
  values.AUTH_MODE !== 'local' ||
  values.LOCAL_AUTH_ENABLED !== 'true' ||
  values.NODE_ENV === 'production'
)
  throw new Error('Access-code setup requires explicit local development authentication');
if (values.LOCAL_TOKEN_ACCESS_CODE) {
  if (
    values.LOCAL_TOKEN_ACCESS_CODE.length < 32 ||
    values.LOCAL_TOKEN_ACCESS_CODE.length > 256 ||
    values.LOCAL_TOKEN_ACCESS_CODE === values.LOCAL_AUTH_SECRET
  )
    throw new Error('Use a separate LOCAL_TOKEN_ACCESS_CODE of at least 32 characters');
  console.log('LOCAL_TOKEN_ACCESS_CODE is already configured; the existing value was preserved.');
} else {
  const line = `LOCAL_TOKEN_ACCESS_CODE=${randomBytes(32).toString('hex')}`;
  const updated = /^LOCAL_TOKEN_ACCESS_CODE=.*$/m.test(source)
    ? source.replace(/^LOCAL_TOKEN_ACCESS_CODE=.*$/m, line)
    : `${source}${source.endsWith('\n') ? '' : '\n'}${line}\n`;
  writeFileSync('.env', updated, { mode: 0o600 });
  console.log('Configured LOCAL_TOKEN_ACCESS_CODE in .env without changing other credentials.');
}
console.log(
  'Open your local .env to copy the access code. Restart the API, then visit /access-token.',
);
