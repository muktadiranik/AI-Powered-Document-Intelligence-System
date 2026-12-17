import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parse } from 'dotenv';

const { values } = parseArgs({
  options: {
    'run-budget-usd': { type: 'string' },
    'daily-budget-usd': { type: 'string' },
    unlimited: { type: 'boolean', default: false },
  },
});
for (const name of ['run-budget-usd', 'daily-budget-usd']) {
  if (
    !values.unlimited &&
    (!/^\d+(\.\d{1,8})?$/.test(values[name] ?? '') || Number(values[name]) <= 0)
  )
    throw Error(`Provide an explicit positive --${name} application limit.`);
}
if (values.unlimited && (values['run-budget-usd'] || values['daily-budget-usd']))
  throw Error('Choose either --unlimited or explicit run/day budgets.');
const source = readFileSync('.env', 'utf8'),
  valuesInFile = parse(source);
const key = valuesInFile.LLM_API_KEY?.trim();
if (!key || key.startsWith('gsk_'))
  throw Error(
    'Save an OpenAI API key as LLM_API_KEY in private .env first. The Groq key cannot be used with OpenAI.',
  );

// Standard pricing verified in official GPT-6 Luna docs on 16 December 2026.
// Review these estimates if provider pricing changes; this helper makes no API call.
const settings = {
  LLM_PROVIDER: 'openai',
  LLM_GROQ_FREE_PLAN: 'false',
  LLM_MODEL: 'gpt-6-luna',
  LLM_REASONING_EFFORT: 'none',
  LLM_SPENDING_LIMITS_ENABLED: values.unlimited ? 'false' : 'true',
  LLM_CHUNKING_VERSION: 'bounded-v2',
  LLM_INVOICE_CONTRACT: 'evidence-v3',
  LLM_CONCURRENCY: '1',
  LLM_TIMEOUT_MS: '60000',
  LLM_MAX_INPUT_BYTES: '32000',
  LLM_MAX_OUTPUT_TOKENS: '8192',
  LLM_MAX_ATTEMPTS: '2',
  LLM_INPUT_USD_PER_MILLION: '0.10',
  LLM_OUTPUT_USD_PER_MILLION: '0.50',
  LLM_RUN_BUDGET_USD: values.unlimited ? '0' : values['run-budget-usd'],
  LLM_DAILY_BUDGET_USD: values.unlimited ? '0' : values['daily-budget-usd'],
};
let updated = source;
for (const [name, value] of Object.entries(settings)) {
  const expression = new RegExp(`^${name}=.*$`, 'm');
  updated = expression.test(updated)
    ? updated.replace(expression, `${name}=${value}`)
    : `${updated}${updated.endsWith('\n') ? '' : '\n'}${name}=${value}\n`;
}
writeFileSync('.env', updated, { mode: 0o600 });
console.log(
  JSON.stringify(
    { ...settings, credentials: 'preserved; not displayed', apiCallsMade: 0 },
    null,
    2,
  ),
);
