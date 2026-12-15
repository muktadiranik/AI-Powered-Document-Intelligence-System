import 'dotenv/config';
import { it, expect } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { Decimal } from 'decimal.js';
import {
  OpenAiInvoiceProvider,
  llmPolicySchema,
  inputTokenUpperBound,
} from '../../packages/business/src/invoice/provider.js';
import { invoiceOutputSchema } from '@docintel/contracts';
const allowed =
  process.env['RUN_LIVE_LLM'] === '1' &&
  !!process.env['LLM_API_KEY'] &&
  !!process.env['LLM_MODEL'] &&
  Number(process.env['LLM_INPUT_USD_PER_MILLION']) > 0 &&
  Number(process.env['LLM_OUTPUT_USD_PER_MILLION']) > 0;
it.skipIf(!allowed)(
  'optional live provider: structured output and usage (not run without opt-in, credentials, model and explicit prices)',
  async () => {
    const policy = llmPolicySchema.parse({
      provider: 'openai',
      model: process.env['LLM_MODEL'],
      timeoutMs: 30000,
      maxOutputTokens: 512,
      maxInputBytes: 8000,
      concurrency: 1,
      inputUsdPerMillion: process.env['LLM_INPUT_USD_PER_MILLION'],
      outputUsdPerMillion: process.env['LLM_OUTPUT_USD_PER_MILLION'],
      runBudgetUsd: process.env['LIVE_TEST_BUDGET_USD'] ?? '0.05',
      dailyBudgetUsd: '1',
      maxAttempts: 1,
      promptVersion: 'invoice-v1',
      schemaVersion: 'invoice-1.0',
    });
    const input = {
      schemaVersion: 'invoice-input-1.0' as const,
      atoms: [
        {
          id: 'test-anchor',
          artifactId: '00000000-0000-4000-8000-000000000001',
          text: 'Synthetic invoice TEST-LIVE-01. Supplier Example. Total USD 5.00. All other values missing.',
          locator: { page: 1 },
          contextOnly: false,
          warnings: [],
        },
      ],
    };
    const upper = new Decimal(inputTokenUpperBound(input))
      .times(policy.inputUsdPerMillion)
      .plus(new Decimal(policy.maxOutputTokens).times(policy.outputUsdPerMillion))
      .div(1000000);
    expect(upper.lte(policy.runBudgetUsd), 'Conservative per-call spending ceiling').toBe(true);
    const result = await new OpenAiInvoiceProvider(process.env['LLM_API_KEY']!).extract(
      input,
      policy,
      AbortSignal.timeout(30000),
    );
    expect(invoiceOutputSchema.safeParse(result.output).success).toBe(true);
    await mkdir('test-results/live', { recursive: true });
    await writeFile(
      'test-results/live/provider.json',
      JSON.stringify(
        {
          at: new Date().toISOString(),
          provider: 'openai',
          model: result.model,
          promptVersion: policy.promptVersion,
          schemaVersion: policy.schemaVersion,
          usage: result.usage,
          conservativeCostCeilingUsd: upper.toFixed(),
          billedCostUsd: null,
          scope: 'one synthetic integration request; not field accuracy',
        },
        null,
        2,
      ),
    );
  },
);
