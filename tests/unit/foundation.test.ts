import { describe, expect, it } from 'vitest';
import {
  loadConfig,
  checkReadiness,
  validateTotal,
  serializeForApi,
  Prisma,
} from '@docintel/business';
import {
  decimalStringSchema,
  foundationJobSchema,
  processorCapabilitiesSchema,
} from '@docintel/contracts';

import { testEnvironment } from '../support/environment.js';
describe('validated configuration', () => {
  it('accepts explicit local development settings', () => {
    expect(loadConfig(testEnvironment).corsOrigins).toEqual(['http://localhost:5173']);
  });
  it.each([
    { NODE_ENV: 'production' },
    { LOCAL_AUTH_ENABLED: 'false' },
    { LOCAL_AUTH_SECRET: 'short' },
    { CORS_ORIGINS: '*' },
    { DATABASE_URL: 'not-a-url' },
  ])('rejects unsafe settings %j', (override) => {
    expect(() => loadConfig({ ...testEnvironment, ...override })).toThrow();
  });
});
describe('readiness', () => {
  it('reports dependency failures independently of healthy dependencies', async () => {
    expect(
      await checkReadiness({
        database: async () => true,
        redis: async () => {
          throw new Error('offline');
        },
      }),
    ).toEqual({ status: 'not_ready', checks: { database: 'up', redis: 'down' } });
  });
  it('bounds a hung dependency check', async () => {
    expect(
      (await checkReadiness({ storage: () => new Promise(() => undefined) }, 20)).checks['storage'],
    ).toBe('down');
  });
});
describe('Decimal boundaries', () => {
  it('calculates in decimal and applies exact tolerance', () => {
    expect(validateTotal('0.1', '0.2', '0.3', '0').outcome).toBe('pass');
    expect(validateTotal('100', '5', '105.02', '0.01').outcome).toBe('fail');
  });
  it('serializes high-precision values and byte lengths as strings', () => {
    const value = '12345678901234567890123456.123456789012';
    expect(
      serializeForApi({ amount: new Prisma.Decimal(value), bytes: 9007199254740993n }),
    ).toEqual({ amount: value, bytes: '9007199254740993' });
  });
  it.each(['NaN', 'Infinity', '1e10', '1.1234567890123', '123456789012345678901234567'])(
    'rejects unsupported financial value %s',
    (value) => {
      expect(decimalStringSchema.safeParse(value).success).toBe(false);
    },
  );
});
describe('versioned contracts', () => {
  it('rejects arbitrary queue payloads', () => {
    expect(foundationJobSchema.safeParse({ organizationId: '../../other-tenant' }).success).toBe(
      false,
    );
  });
  it('does not claim implemented processing', () => {
    expect(
      processorCapabilitiesSchema.safeParse({
        contractVersion: '1.0',
        service: 'document-processor',
        processingImplemented: true,
        ocr: true,
        parsers: [],
      }).success,
    ).toBe(false);
  });
});
