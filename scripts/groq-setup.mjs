import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';
if (process.argv.slice(2).join(' ') !== '--free-plan')
  throw Error(
    'Use --free-plan only after confirming the Groq organization has paid billing disabled.',
  );
const source = readFileSync('.env', 'utf8'),
  values = parse(source);
if (!values.LLM_API_KEY?.trim()) throw Error('Save the Groq API key as LLM_API_KEY in .env first.');
let updated = source;
for (const [name, value] of Object.entries({
  LLM_PROVIDER: 'groq',
  LLM_GROQ_FREE_PLAN: 'true',
  LLM_MODEL: 'openai/gpt-oss-20b',
  LLM_CONCURRENCY: '1',
  LLM_TIMEOUT_MS: '60000',
  LLM_MAX_INPUT_BYTES: '6000',
  LLM_MAX_OUTPUT_TOKENS: '4096',
  LLM_MAX_ATTEMPTS: '2',
  LLM_INPUT_USD_PER_MILLION: '0',
  LLM_OUTPUT_USD_PER_MILLION: '0',
  LLM_RUN_BUDGET_USD: '0',
  LLM_DAILY_BUDGET_USD: '0',
})) {
  const expression = new RegExp(`^${name}=.*$`, 'm');
  updated = expression.test(updated)
    ? updated.replace(expression, `${name}=${value}`)
    : `${updated}${updated.endsWith('\n') ? '' : '\n'}${name}=${value}\n`;
}
writeFileSync('.env', updated, { mode: 0o600 });
console.log(
  'Configured Groq gpt-oss-20b for the operator-confirmed Free Plan. Credentials were preserved.',
);
console.log(
  'No model call was made. Rebuild/recreate API and worker. Keep Groq paid billing disabled; this setting cannot control provider billing.',
);
