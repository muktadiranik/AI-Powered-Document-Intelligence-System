import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  batchRequestSchema,
  processingRequestSchema,
  processingLimitsSchema,
} from '@docintel/contracts';
import { inspectSignature } from '../../packages/business/src/file-signatures.js';
import { processingLimits } from '../../packages/business/src/processing-policy.js';
import { loadConfig } from '@docintel/business';
import { testEnvironment } from '../support/environment.js';

describe('untrusted file admission', () => {
  it.each([
    ['digital-invoice.pdf', 'pdf'],
    ['invoice.jpg', 'jpeg'],
    ['invoice.png', 'png'],
    ['two-frames.tiff', 'tiff'],
    ['two-sheets.xlsx', 'xlsx'],
    ['legacy.xls', 'xls'],
    ['transactions.csv', 'csv'],
    ['adapters/utf16.csv', 'csv'],
    ['adapters/cp1252.csv', 'csv'],
  ])('classifies %s from actual bytes', async (name, format) => {
    expect(inspectSignature((await readFile(`tests/fixtures/${name}`)).subarray(0, 8192))).toBe(
      format,
    );
  });
  it.each([Buffer.from([0, 1, 2]), Buffer.from('<html>not an invoice</html>'), Buffer.alloc(0)])(
    'rejects unsupported or empty bytes',
    (bytes) => expect(() => inspectSignature(bytes)).toThrow(),
  );
  it('rejects repeated client IDs and path-like URL source envelopes', () => {
    const clientId = randomUUID();
    const file = { clientId, name: 'original.pdf', byteLength: 100 };
    expect(batchRequestSchema.safeParse({ files: [file, file] }).success).toBe(false);
    expect(
      processingRequestSchema.safeParse({
        contractVersion: '2.0',
        source: { url: 'http://169.254.169.254/metadata' },
      }).success,
    ).toBe(false);
  });
  it('refuses unsafe resource settings and validates the persisted policy snapshot', () => {
    const limits = processingLimits(loadConfig(testEnvironment));
    expect(processingLimitsSchema.parse(limits).maxPages).toBe(1000);
    expect(() => loadConfig({ ...testEnvironment, MAX_PAGES: '1001' })).toThrow();
    expect(() => loadConfig({ ...testEnvironment, UNIT_TIMEOUT_MS: '0' })).toThrow();
  });
});
