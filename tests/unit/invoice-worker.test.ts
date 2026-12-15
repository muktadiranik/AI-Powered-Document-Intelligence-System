import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { invoiceHeaderKeys, invoiceLineKeys } from '@docintel/contracts';
import type { Intermediate, InvoiceFragment } from '@docintel/contracts';
import {
  loadConfig,
  createLogger,
  FakeInvoiceProvider,
  InvoiceFailure,
  invoicePolicy,
  unavailable,
} from '@docintel/business';
import type {
  InvoiceExtractionService,
  Storage,
  createRedis,
  InvoiceInput,
} from '@docintel/business';
import { invoiceRunner } from '../../apps/worker/src/invoice.js';
import { testEnvironment } from '../support/environment.js';

function setup(fail: (n: number) => InvoiceFailure | null, many = false) {
  const config = loadConfig({
    ...testEnvironment,
    LLM_PROVIDER: 'fake',
    LLM_MAX_INPUT_BYTES: '2048',
  });
  const task = {
    contractVersion: '2.0',
    organizationId: randomUUID(),
    documentId: randomUUID(),
    jobId: randomUUID(),
    unitId: randomUUID(),
    requestId: randomUUID(),
    dispatchGeneration: 0,
  };
  const artifactId = randomUUID(),
    sourceUnit = randomUUID();
  const ir: Intermediate = {
    schemaVersion: '1.0',
    documentId: task.documentId,
    unitId: sourceUnit,
    sourceName: 'receipt.pdf',
    kind: 'pdf_page',
    textBlocks: Array.from({ length: many ? 35 : 1 }, (_, n) => ({
      text: `Receipt item ${n} ` + 'x'.repeat(many ? 100 : 0),
      box: [0, 0, 1, 1],
      polygon: [],
      method: 'digital',
      source: { page: 1 },
    })),
    tables: [],
    engines: [],
    warnings: [],
    quality: {},
    transforms: [],
    metadata: {},
    text: '',
    regions: [],
    page: 1,
  };
  let n = 0;
  const provider = new FakeInvoiceProvider((input: InvoiceInput) => {
    const failure = fail(++n);
    if (failure) throw failure;
    const atom = input.atoms.find((a) => !a.contextOnly)!;
    const raw = /^Receipt item \d+/.exec(atom.text)![0];
    const fields = Object.fromEntries(
      invoiceHeaderKeys.map((k) => [k, unavailable()]),
    ) as InvoiceFragment['fields'];
    const lineFields = Object.fromEntries(
      invoiceLineKeys.map((k) => [k, unavailable()]),
    ) as InvoiceFragment['lineItems'][number]['fields'];
    lineFields.description = {
      raw,
      normalized: raw,
      unavailableReason: null,
      evidence: [{ atomId: atom.id, quote: raw }],
      candidates: [],
    };
    return {
      schemaVersion: 'invoice-1.0',
      classification: 'supported',
      reason: null,
      invoices: [
        {
          documentType: 'receipt',
          isContinuation: false,
          anchorIds: [],
          fields,
          lineItems: [{ anchorIds: [atom.id], fields: lineFields }],
          warnings: [],
        },
      ],
    };
  });
  const service = {
    claim: vi.fn(async () => ({
      token: randomUUID(),
      options: { artifactId, previousArtifactId: null, ordinal: 0 },
      policy: invoicePolicy(config),
    })),
    heartbeat: vi.fn(async () => true),
    artifact: vi.fn(async () => ({
      unitId: sourceUnit,
      objectKey: 'safe-key',
      objectVersion: 'v1',
      sha256: 'a'.repeat(64),
      byteLength: 100n,
    })),
    reserve: vi.fn(async () => ({ call: { id: randomUUID() }, cached: null })),
    recordCall: vi.fn(async () => undefined),
    finish: vi.fn(async () => true),
  };
  const storage = { verifyArtifact: vi.fn(async () => ir) };
  const redis = { set: vi.fn(async () => 'OK'), eval: vi.fn(async () => 1) };
  const run = invoiceRunner(
    config,
    storage as unknown as Storage,
    service as unknown as InvoiceExtractionService,
    redis as unknown as ReturnType<typeof createRedis>,
    createLogger('invoice-test', 'silent'),
    () => provider,
  );
  return { run: () => run(task), service, provider };
}
it('worker retries a rate limit and commits validated receipt observations through the service', async () => {
  const { run, service } = setup((n) =>
    n === 1 ? new InvoiceFailure('PROVIDER_RATE_LIMIT', true) : null,
  );
  await run();
  expect(service.reserve).toHaveBeenCalledTimes(2);
  expect((service.recordCall.mock.calls as unknown as unknown[][])[0]?.[3]).toBe(
    'PROVIDER_RATE_LIMIT',
  );
  const call = service.finish.mock.calls[0] as unknown as [
    unknown,
    unknown,
    { output: { invoices: InvoiceFragment[] } }[],
    string?,
  ];
  expect(call[2][0]!.output.invoices[0]!.documentType).toBe('receipt');
  expect(call[3]).toBeUndefined();
});
it('worker bounds transient retries and records a structured terminal reason', async () => {
  const { run, service } = setup(() => new InvoiceFailure('PROVIDER_RATE_LIMIT', true));
  await run();
  expect(service.reserve).toHaveBeenCalledTimes(3);
  expect(service.finish).toHaveBeenCalledWith(
    expect.anything(),
    expect.any(String),
    [],
    'PROVIDER_RATE_LIMIT',
  );
});
it('worker preserves a completed chunk when a later chunk is refused without retrying the refusal', async () => {
  const { run, service } = setup(
    (n) => (n === 2 ? new InvoiceFailure('PROVIDER_REFUSAL') : null),
    true,
  );
  await run();
  expect(service.reserve).toHaveBeenCalledTimes(2);
  expect(service.finish).toHaveBeenCalledWith(
    expect.anything(),
    expect.any(String),
    [expect.objectContaining({ output: expect.objectContaining({ classification: 'supported' }) })],
    'PROVIDER_REFUSAL',
  );
});
