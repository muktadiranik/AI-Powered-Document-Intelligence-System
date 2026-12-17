import { readFile } from 'node:fs/promises';
import {
  invoiceJsonSchema,
  invoiceDecimalJsonSchema,
  invoiceEvidenceJsonSchema,
  bindInvoiceEvidenceSchema,
  invoiceHeaderKeys,
  invoiceLineKeys,
} from '@docintel/contracts';
import type { InvoiceOutput, InvoiceFragment, ExtractedField } from '@docintel/contracts';
import { InvoiceFailure, unavailable } from './validation.js';
import { digest } from './input.js';
import type { InvoiceInput } from './input.js';
import { z } from 'zod';

export const llmPolicySchema = z
  .object({
    provider: z.enum(['disabled', 'fake', 'openai', 'groq']),
    groqFreePlan: z.boolean().optional(),
    spendingLimitsEnabled: z.boolean().optional(),
    chunkingVersion: z.enum(['legacy-v1', 'bounded-v2']).optional(),
    model: z.string().min(1).max(200),
    reasoningEffort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    timeoutMs: z.number().int().min(1000).max(120000),
    maxOutputTokens: z.number().int().min(256).max(16000),
    maxInputBytes: z.number().int().min(2048).max(64000),
    concurrency: z.number().int().min(1).max(4),
    inputUsdPerMillion: z.string().regex(/^\d+(\.\d{1,8})?$/),
    outputUsdPerMillion: z.string().regex(/^\d+(\.\d{1,8})?$/),
    runBudgetUsd: z.string().regex(/^\d+(\.\d{1,8})?$/),
    dailyBudgetUsd: z.string().regex(/^\d+(\.\d{1,8})?$/),
    maxAttempts: z.number().int().min(1).max(3),
    promptVersion: z.enum(['invoice-v1', 'invoice-v2']),
    schemaVersion: z.enum(['invoice-1.0', 'invoice-1.0-decimal-v2', 'invoice-1.0-evidence-v3']),
  })
  .strict();
export type LlmPolicy = z.infer<typeof llmPolicySchema>;
export interface ProviderResult {
  output: unknown;
  model: string;
  responseId: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
}
export interface InvoiceProvider {
  readonly version: string;
  extract(input: InvoiceInput, policy: LlmPolicy, signal: AbortSignal): Promise<ProviderResult>;
}
export const invoicePrompt = await readFile(
  new URL('../../prompts/invoice/v1/system.txt', import.meta.url),
  'utf8',
);
export const promptHash = digest(invoicePrompt);
export const schemaHash = digest(invoiceJsonSchema);
const decimalPrompt = await readFile(
  new URL('../../prompts/invoice/v2/system.txt', import.meta.url),
  'utf8',
);
export function invoiceContract(
  policy?: Pick<LlmPolicy, 'promptVersion' | 'schemaVersion'>,
  input?: InvoiceInput,
) {
  if (!policy || (policy.promptVersion === 'invoice-v1' && policy.schemaVersion === 'invoice-1.0'))
    return { prompt: invoicePrompt, schema: invoiceJsonSchema, promptHash, schemaHash };
  if (policy.promptVersion === 'invoice-v2' && policy.schemaVersion === 'invoice-1.0-decimal-v2')
    return {
      prompt: decimalPrompt,
      schema: invoiceDecimalJsonSchema,
      promptHash: digest(decimalPrompt),
      schemaHash: digest(invoiceDecimalJsonSchema),
    };
  if (policy.promptVersion === 'invoice-v2' && policy.schemaVersion === 'invoice-1.0-evidence-v3') {
    const schema = input
      ? bindInvoiceEvidenceSchema(input.atoms.map((a) => a.id))
      : invoiceEvidenceJsonSchema;
    return {
      prompt: decimalPrompt,
      schema,
      promptHash: digest(decimalPrompt),
      schemaHash: digest(schema),
    };
  }
  throw new InvoiceFailure('PROVIDER_CONTRACT_MISMATCH');
}
export function inputTokenUpperBound(
  input: InvoiceInput,
  policy?: Pick<LlmPolicy, 'promptVersion' | 'schemaVersion'>,
) {
  const contract = invoiceContract(policy, input);
  // UTF-8 bytes conservatively bound content tokens; allowance covers message framing.
  return (
    Buffer.byteLength(JSON.stringify(input)) +
    Buffer.byteLength(contract.prompt) +
    Buffer.byteLength(JSON.stringify(contract.schema)) +
    2048
  );
}
export async function boundedJson(response: Response) {
  if (!response.body) throw new InvoiceFailure('PROVIDER_EMPTY');
  const reader = response.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 2_000_000) throw new InvoiceFailure('PROVIDER_OUTPUT_TOO_LARGE');
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (e) {
    await reader.cancel().catch(() => undefined);
    if (e instanceof InvoiceFailure) throw e;
    throw new InvoiceFailure('PROVIDER_INVALID_JSON');
  }
}
const responseSchema = z
  .object({
    id: z.string(),
    model: z.string(),
    status: z.string(),
    output: z.array(
      z
        .object({
          type: z.string(),
          content: z
            .array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())
            .optional(),
        })
        .passthrough(),
    ),
    usage: z
      .object({
        input_tokens: z.number().int().nonnegative(),
        output_tokens: z.number().int().nonnegative(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();
/** Real integration: fixed HTTPS origin, no document-selected endpoint or tools. */
export class OpenAiInvoiceProvider implements InvoiceProvider {
  readonly version = 'openai-responses-rest-v1';
  constructor(
    private readonly apiKey: string,
    private readonly transport: typeof fetch = fetch,
  ) {}
  async extract(
    input: InvoiceInput,
    policy: LlmPolicy,
    signal: AbortSignal,
  ): Promise<ProviderResult> {
    const contract = invoiceContract(policy, input);
    let response: Response;
    try {
      response = await this.transport('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: policy.model,
          ...(policy.reasoningEffort ? { reasoning: { effort: policy.reasoningEffort } } : {}),
          store: false,
          background: false,
          stream: false,
          instructions: contract.prompt,
          input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify(input) }] }],
          tools: [],
          max_output_tokens: policy.maxOutputTokens,
          text: {
            format: {
              type: 'json_schema',
              name: 'invoice_v1',
              strict: true,
              schema: contract.schema,
            },
          },
        }),
      });
    } catch {
      throw new InvoiceFailure(signal.aborted ? 'PROVIDER_TIMEOUT' : 'PROVIDER_NETWORK', true);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new InvoiceFailure(
        response.status === 429 ? 'PROVIDER_RATE_LIMIT' : `PROVIDER_HTTP_${response.status}`,
        response.status === 429 || response.status >= 500,
      );
    }
    let body: unknown;
    try {
      body = await boundedJson(response);
    } catch (e) {
      if (signal.aborted) throw new InvoiceFailure('PROVIDER_TIMEOUT', true);
      throw e;
    }
    const parsed = responseSchema.safeParse(body);
    if (!parsed.success) throw new InvoiceFailure('PROVIDER_ENVELOPE_INVALID');
    const envelope = parsed.data;
    if (envelope.output.some((item) => item.content?.some((c) => c.type === 'refusal')))
      throw new InvoiceFailure('PROVIDER_REFUSAL');
    if (envelope.status !== 'completed')
      throw new InvoiceFailure(
        envelope.status === 'incomplete' ? 'PROVIDER_TRUNCATED' : 'PROVIDER_FAILED',
      );
    if (envelope.output.some((item) => !['message', 'reasoning'].includes(item.type)))
      throw new InvoiceFailure('PROVIDER_TOOL_OUTPUT');
    const outputs = envelope.output
      .flatMap((item) => item.content ?? [])
      .filter((c) => c.type === 'output_text');
    if (outputs.length !== 1 || !outputs[0]?.text) throw new InvoiceFailure('PROVIDER_EMPTY');
    let output: unknown;
    try {
      output = JSON.parse(outputs[0].text);
    } catch {
      throw new InvoiceFailure('PROVIDER_INVALID_JSON');
    }
    return {
      output,
      model: envelope.model,
      responseId: envelope.id,
      usage: envelope.usage
        ? { inputTokens: envelope.usage.input_tokens, outputTokens: envelope.usage.output_tokens }
        : null,
    };
  }
}
/** FAKE TEST PROVIDER. Exact labelled fixture rows only; no AI or production accuracy claim. */
export class FakeInvoiceProvider implements InvoiceProvider {
  readonly version = 'FAKE-labelled-fixtures-v1';
  constructor(private readonly scripted?: (input: InvoiceInput) => unknown) {}
  async extract(input: InvoiceInput): Promise<ProviderResult> {
    if (this.scripted)
      return { output: this.scripted(input), model: 'FAKE', responseId: null, usage: null };
    const invoices: InvoiceFragment[] = [];
    let current: InvoiceFragment | undefined;
    for (const atom of input.atoms) {
      const [label, ...values] = atom.text.split('\t');
      const raw = values.join('\t');
      if (label === 'invoiceNumber' && !atom.contextOnly) {
        current = {
          documentType: 'invoice',
          isContinuation: false,
          anchorIds: [atom.id],
          fields: Object.fromEntries(
            invoiceHeaderKeys.map((key) => [key, unavailable()]),
          ) as InvoiceFragment['fields'],
          lineItems: [],
          warnings: ['FAKE_PROVIDER_TEST_OUTPUT'],
        };
        invoices.push(current);
      }
      if (
        current &&
        label &&
        invoiceHeaderKeys.includes(label as (typeof invoiceHeaderKeys)[number]) &&
        raw
      ) {
        current.fields[label as (typeof invoiceHeaderKeys)[number]] = {
          raw,
          normalized: raw,
          unavailableReason: null,
          evidence: [{ atomId: atom.id, quote: raw }],
          candidates: [],
        };
      }
      if (current && label === 'line' && raw) {
        const fields = Object.fromEntries(
          invoiceLineKeys.map((key) => [key, unavailable()]),
        ) as Record<(typeof invoiceLineKeys)[number], ExtractedField>;
        fields.description = {
          raw,
          normalized: raw,
          unavailableReason: null,
          evidence: [{ atomId: atom.id, quote: raw }],
          candidates: [],
        };
        current.lineItems.push({ anchorIds: [atom.id], fields });
      }
    }
    const output: InvoiceOutput = {
      schemaVersion: 'invoice-1.0',
      classification: invoices.length ? 'supported' : 'unsupported',
      reason: invoices.length
        ? null
        : 'FAKE provider recognizes only labelled deterministic fixture rows',
      invoices,
    };
    return { output, model: 'FAKE', responseId: null, usage: { inputTokens: 0, outputTokens: 0 } };
  }
}
