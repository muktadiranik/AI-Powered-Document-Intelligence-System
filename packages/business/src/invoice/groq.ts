import { z } from 'zod';
import { boundedJson, invoiceContract } from './provider.js';
import type { InvoiceProvider, LlmPolicy, ProviderResult } from './provider.js';
import type { InvoiceInput } from './input.js';
import { InvoiceFailure } from './validation.js';

const envelopeSchema = z.object({
  id: z.string(),
  model: z.string(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable(),
        message: z.object({
          role: z.literal('assistant'),
          content: z.string().nullable(),
          refusal: z.string().nullable().optional(),
          tool_calls: z.array(z.unknown()).optional(),
          function_call: z.unknown().optional(),
        }),
      }),
    )
    .length(1),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative(),
      completion_tokens: z.number().int().nonnegative(),
    })
    .nullable()
    .optional(),
});

/** Fixed Groq origin; no document-selected endpoint, browser tools or paid fallback. */
export class GroqInvoiceProvider implements InvoiceProvider {
  readonly version = 'groq-chat-completions-rest-v1';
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
      response = await this.transport('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: policy.model,
          messages: [
            { role: 'system', content: contract.prompt },
            { role: 'user', content: JSON.stringify(input) },
          ],
          stream: false,
          temperature: 0,
          max_completion_tokens: policy.maxOutputTokens,
          response_format: {
            type: 'json_schema',
            json_schema: {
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
    } catch (error) {
      if (signal.aborted) throw new InvoiceFailure('PROVIDER_TIMEOUT', true);
      throw error;
    }
    const parsed = envelopeSchema.safeParse(body);
    if (!parsed.success) throw new InvoiceFailure('PROVIDER_ENVELOPE_INVALID');
    const envelope = parsed.data,
      choice = envelope.choices[0]!;
    if (choice.message.refusal || choice.finish_reason === 'content_filter')
      throw new InvoiceFailure('PROVIDER_REFUSAL');
    if (
      choice.message.tool_calls?.length ||
      choice.message.function_call ||
      ['tool_calls', 'function_call'].includes(choice.finish_reason ?? '')
    )
      throw new InvoiceFailure('PROVIDER_TOOL_OUTPUT');
    if (choice.finish_reason !== 'stop')
      throw new InvoiceFailure(
        choice.finish_reason === 'length' ? 'PROVIDER_TRUNCATED' : 'PROVIDER_FAILED',
      );
    if (!choice.message.content) throw new InvoiceFailure('PROVIDER_EMPTY');
    let output: unknown;
    try {
      output = JSON.parse(choice.message.content);
    } catch {
      throw new InvoiceFailure('PROVIDER_INVALID_JSON');
    }
    return {
      output,
      model: envelope.model,
      responseId: envelope.id,
      usage: envelope.usage
        ? {
            inputTokens: envelope.usage.prompt_tokens,
            outputTokens: envelope.usage.completion_tokens,
          }
        : null,
    };
  }
}
