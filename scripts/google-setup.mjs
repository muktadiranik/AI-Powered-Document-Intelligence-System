import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';
const source = readFileSync('.env', 'utf8'),
  values = parse(source);
let updated = source;
for (const [name, value] of Object.entries({
  AUTH_MODE: 'google',
  LOCAL_AUTH_ENABLED: 'false',
  GOOGLE_CLIENT_ID: values.GOOGLE_CLIENT_ID ?? '',
  GOOGLE_ORGANIZATION_ID: values.GOOGLE_ORGANIZATION_ID || '22222222-2222-4222-8222-222222222222',
})) {
  const expression = new RegExp(`^${name}=.*$`, 'm');
  updated = expression.test(updated)
    ? updated.replace(expression, `${name}=${value}`)
    : `${updated}${updated.endsWith('\n') ? '' : '\n'}${name}=${value}\n`;
}
writeFileSync('.env', updated, { mode: 0o600 });
console.log(
  'Selected Google authentication and disabled local sign-in. Existing credentials and Google client configuration were preserved.',
);
console.log(
  'Configure GOOGLE_CLIENT_ID, then rebuild/start the stack. Any Google account can sign in.',
);
