import 'dotenv/config';
import { it, expect } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  GroqInvoiceProvider,
  invoicePolicy,
  loadConfig,
  validateInvoiceOutput,
} from '@docintel/business';
const enabled = process.env.RUN_LIVE_LLM === '1' && process.env.LLM_PROVIDER === 'groq';
it.skipIf(!enabled)(
  'optional live Groq: real strict invoice schema, evidence and usage',
  async () => {
    const config = loadConfig(),
      policy = invoicePolicy(config);
    const input = {
      schemaVersion: 'invoice-input-1.0' as const,
      atoms: [
        {
          id: 'synthetic-anchor',
          artifactId: '00000000-0000-4000-8000-000000000001',
          locator: { page: 1 },
          text: 'SYNTHETIC INVOICE\nInvoice number: GROQ-TEST-001\nSupplier: Example Widgets\nTotal: USD 5.00\nOther fields are absent.',
          contextOnly: false,
          warnings: [],
        },
      ],
    };
    const start = performance.now();
    const result = await new GroqInvoiceProvider(config.LLM_API_KEY).extract(
      input,
      policy,
      AbortSignal.timeout(policy.timeoutMs),
    );
    const validated = validateInvoiceOutput(result.output, input);
    expect(validated.invoices).toHaveLength(1);
    expect(validated.invoices[0]?.fields.invoiceNumber.normalized).toBe('GROQ-TEST-001');
    expect(validated.invoices[0]?.fields.total.normalized).toBe('5.00');
    expect(validated.invoices[0]?.fields.customerName.normalized).toBeNull();
    expect(result.usage?.inputTokens).toBeGreaterThan(0);
    await mkdir('test-results/live', { recursive: true });
    await writeFile(
      'test-results/live/groq.json',
      JSON.stringify(
        {
          at: new Date().toISOString(),
          provider: 'groq',
          model: result.model,
          usage: result.usage,
          promptVersion: policy.promptVersion,
          schemaVersion: policy.schemaVersion,
          latencyMs: performance.now() - start,
          configuredFreePlan: policy.groqFreePlan,
          billedCostUsd: null,
          scope:
            'one synthetic adapter request, not representative extraction accuracy or verified provider billing',
        },
        null,
        2,
      ),
    );
  },
);
