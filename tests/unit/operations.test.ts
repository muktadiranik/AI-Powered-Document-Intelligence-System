import { describe, expect, it, vi } from 'vitest';
import { createLogger, loadConfig, shutdownOnce } from '@docintel/business';
import { authorizedScrape } from '../../apps/worker/src/metrics.js';
import { testEnvironment } from '../support/environment.js';
import { PassThrough, Writable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  encryptTo,
  decryptTo,
  signManifest,
  verifyManifest,
} from '../../scripts/operations/crypto.js';

describe('operational boundaries', () => {
  it('redacts nested credentials, payloads, error strings and signed URLs from actual logs', () => {
    let output = '';
    const logger = createLogger('security-test', 'info', {
      write: (chunk) => {
        output += chunk;
      },
    });
    logger.info(
      {
        nested: { authorization: 'SENSITIVE', body: { invoice: 'PRIVATE_DOCUMENT' } },
        config: {
          LLM_API_KEY: 'SENSITIVE',
          S3_SECRET_KEY: 'SENSITIVE',
          processorServiceToken: 'SENSITIVE',
          REDIS_PASSWORD: 'SENSITIVE',
          LOCAL_TOKEN_ACCESS_CODE: 'SENSITIVE',
          accessCode: 'SENSITIVE',
        },
        usage: { inputTokens: 10 },
        err: new Error('password=SENSITIVE'),
      },
      'request https://storage/path?X-Amz-Signature=SENSITIVE Bearer SENSITIVE',
    );
    expect(output).not.toContain('SENSITIVE');
    expect(output).not.toContain('PRIVATE_DOCUMENT');
    expect(JSON.parse(output).usage.inputTokens).toBe(10);
  });
  it('drains once for repeated signals and enforces a deadline', async () => {
    vi.useFakeTimers();
    try {
      let complete!: () => void;
      const work = vi.fn(
        () =>
          new Promise<void>((r) => {
            complete = r;
          }),
      );
      const expired = vi.fn(),
        stop = shutdownOnce(work, 100, expired);
      const a = stop();
      expect(stop()).toBe(a);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(101);
      expect(expired).toHaveBeenCalledOnce();
      complete();
      await a;
      expect(work).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps worker scrape authority separate and disabled without a configured token', () => {
    expect(authorizedScrape('Bearer secret', '')).toBe(false);
    expect(authorizedScrape('Bearer wrong', 'correct')).toBe(false);
    expect(authorizedScrape('Bearer correct', 'correct')).toBe(true);
  });
  it('fails closed on production plaintext connections', () => {
    expect(() =>
      loadConfig({
        ...testEnvironment,
        NODE_ENV: 'production',
        AUTH_MODE: 'oidc',
        OIDC_ISSUER: 'https://issuer.example',
        OIDC_JWKS_URL: 'https://issuer.example/jwks',
        S3_ENDPOINT: 'https://storage.example',
        PROCESSOR_URL: 'https://processor.example',
      }),
    ).toThrow(/Production Redis/);
  });
  it('encrypts binary streams and authenticates ciphertext and manifests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'docintel-crypto-'));
    try {
      const path = join(dir, 'data.enc'),
        key = randomBytes(32),
        source = new PassThrough();
      const pending = encryptTo(source, path, key);
      source.end(Buffer.from([0, 255, 13, 10, 42]));
      const meta = await pending;
      const chunks: Buffer[] = [];
      await decryptTo(
        path,
        new Writable({
          write(chunk, _encoding, done) {
            chunks.push(Buffer.from(chunk));
            done();
          },
        }),
        key,
        meta,
      );
      expect(Buffer.concat(chunks)).toEqual(Buffer.from([0, 255, 13, 10, 42]));
      expect(await readFile(path)).not.toEqual(Buffer.from([0, 255, 13, 10, 42]));
      expect(() => verifyManifest({ data: 2 }, signManifest({ data: 1 }, key), key)).toThrow();
      await expect(
        decryptTo(
          path,
          new Writable({
            write(_c, _e, d) {
              d();
            },
          }),
          randomBytes(32),
          meta,
        ),
      ).rejects.toThrow();
    } finally {
      expect(dirname(resolve(dir))).toBe(resolve(tmpdir()));
      expect(basename(dir)).toMatch(/^docintel-crypto-/);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
