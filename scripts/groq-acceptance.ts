import 'dotenv/config';
import assert from 'node:assert/strict';
assert(
  process.env.LLM_PROVIDER === 'groq' && process.env.LLM_GROQ_FREE_PLAN === 'true',
  'test:groq requires the confirmed Groq Free Plan configuration',
);
await import('./invoice-provider-acceptance.js');
