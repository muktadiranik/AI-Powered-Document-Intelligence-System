import { createHash, randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import {
  processingRequestSchema,
  processingResponseSchema,
  unitTaskSchema,
  intermediateSchema,
} from '@docintel/contracts';
import type { Config, Storage, PipelineService, Logger, createRedis } from '@docintel/business';
import { logContext } from '@docintel/business';

export function processingRunner(
  config: Config,
  storage: Storage,
  pipeline: PipelineService,
  redis: ReturnType<typeof createRedis>,
  logger: Logger,
) {
  async function post(path: string, value: Record<string, unknown>, signal: AbortSignal) {
    const body = JSON.stringify(value);
    const jwt = await new SignJWT({ bodySha256: createHash('sha256').update(body).digest('hex') })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('docintel-worker')
      .setAudience('docintel-processor-v2')
      .setSubject(String(value['unitId']))
      .setJti(String(value['attemptId']))
      .setIssuedAt()
      .setExpirationTime('4m')
      .sign(new TextEncoder().encode(config.PROCESSOR_SERVICE_TOKEN));
    return fetch(new URL(path, config.PROCESSOR_URL), {
      method: 'POST',
      body,
      headers: {
        authorization: `Bearer ${jwt}`,
        'content-type': 'application/json',
        'x-request-id': logContext.getStore()?.requestId ?? randomUUID(),
        'x-document-id': String(value['documentId'] ?? ''),
        'x-job-id': String(value['jobId'] ?? ''),
      },
      signal,
    });
  }
  return async (input: unknown) => {
    const task = unitTaskSchema.parse(input);
    // Expiring global permits bound private processor concurrency across worker replicas.
    const owner = randomUUID();
    let slot: string | undefined;
    for (let i = 0; i < config.PROCESSOR_SLOTS; i++) {
      const key = `docintel:processor-slot:${i}`;
      if (await redis.set(key, owner, 'PX', config.UNIT_TIMEOUT_MS + 25000, 'NX')) {
        slot = key;
        break;
      }
    }
    if (!slot) return; // The durable outbox republishes an unclaimed unit.
    let watcher: ReturnType<typeof setInterval> | undefined;
    let checking = false;
    try {
      const claim = await pipeline.claim(task);
      if (!claim) return;
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
        1,
        slot,
        owner,
        claim.limits.durationMs + 25000,
      );
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(claim.limits.durationMs + 5000),
      ]);
      const cancel = () => {
        controller.abort();
        void post(
          '/internal/v2/cancel',
          { contractVersion: '2.0', unitId: task.unitId, attemptId: claim.attempt.id },
          AbortSignal.timeout(3000),
        ).catch(() => undefined);
      };
      watcher = setInterval(() => {
        if (checking) return;
        checking = true;
        void pipeline
          .active(task, claim.token)
          .then((active) => {
            if (!active) cancel();
          })
          .catch(cancel)
          .finally(() => {
            checking = false;
          });
      }, 300);
      try {
        if (
          !claim.job.sourceKey ||
          !claim.job.sourceVersion ||
          !claim.job.sourceHash ||
          !claim.job.document?.format
        ) {
          await pipeline.fail(task, claim.token, {
            code: 'UPLOAD_INCOMPLETE',
            message: 'Source was not sealed before the upload lease expired',
            retryable: false,
          });
          return;
        }
        const expires = Math.min(300, Math.ceil(claim.limits.durationMs / 1000) + 20);
        const request = processingRequestSchema.parse({
          contractVersion: '2.0',
          organizationId: task.organizationId,
          documentId: task.documentId,
          jobId: task.jobId,
          unitId: task.unitId,
          attemptId: claim.attempt.id,
          idempotencyKey: `${task.unitId}:${claim.unit.inputChecksum}:${claim.job.pipelineVersion}`,
          format: claim.job.document.format,
          sourceName: claim.job.document.name,
          source: {
            ...(await storage.reference(
              claim.job.sourceKey,
              'GET',
              claim.job.sourceVersion,
              expires,
            )),
            versionId: claim.job.sourceVersion,
            sha256: claim.job.sourceHash,
            byteLength: Number(claim.job.sourceBytes),
          },
          output: await storage.reference(claim.outputKey, 'PUT', undefined, expires),
          options: claim.unit.options,
          limits: claim.limits,
        });
        const response = await post('/internal/v2/units', request, signal);
        if (!response.ok)
          throw new Error(
            [429, 503].includes(response.status) ? 'PROCESSOR_UNAVAILABLE' : 'CONTRACT_REJECTED',
          );
        // Envelope and artifact are independently bounded and verified before any commit.
        const text = await response.text();
        if (text.length > 65536) throw new Error('CONTRACT_MISMATCH');
        const result = processingResponseSchema.parse(JSON.parse(text));
        if (
          result.unitId !== task.unitId ||
          result.attemptId !== claim.attempt.id ||
          result.idempotencyKey !== request.idempotencyKey
        )
          throw new Error('CONTRACT_MISMATCH');
        if (result.status !== 'succeeded') {
          await pipeline.fail(
            task,
            claim.token,
            result.error ?? {
              code: 'PROCESSOR_FAILED',
              message: 'Processor did not produce a successful result',
              retryable: false,
            },
          );
          return;
        }
        if (!result.artifact || result.artifact.key !== claim.outputKey)
          throw new Error('CONTRACT_MISMATCH');
        const artifact = await storage.verifyArtifact(
          claim.outputKey,
          result.artifact.versionId,
          result.artifact.sha256,
          result.artifact.byteLength,
          claim.limits.maxArtifactBytes,
          signal,
        );
        const coverage = { incomplete: false, hasUsableText: false };
        if (claim.unit.stage !== 'probe') {
          const ir = intermediateSchema.parse(artifact);
          if (ir.documentId !== task.documentId || ir.unitId !== task.unitId)
            throw new Error('CONTRACT_MISMATCH');
          coverage.incomplete =
            ir.quality['ocrIncomplete'] === true ||
            ir.warnings.some((w) => w.startsWith('OCR_DISABLED:'));
          coverage.hasUsableText = ir.textBlocks.some((b) => b.text.trim().length > 0);
        }
        const committed = await pipeline.complete(
          task,
          claim.token,
          claim.attempt.id,
          result,
          coverage,
        );
        logger.info(
          {
            jobId: task.jobId,
            documentId: task.documentId,
            unitId: task.unitId,
            attemptId: claim.attempt.id,
          },
          committed
            ? 'Processing unit committed'
            : 'Late processing result discarded by database fence',
        );
      } catch (error) {
        const code = signal.aborted
          ? 'DEADLINE_EXCEEDED'
          : error instanceof Error && 'code' in error && /^P\d{4}$/.test(String(error.code))
            ? 'PERSISTENCE_FAILED'
            : error instanceof Error &&
                ['CONTRACT_MISMATCH', 'CONTRACT_REJECTED'].includes(error.message)
              ? error.message
              : 'PROCESSOR_UNAVAILABLE';
        cancel();
        await pipeline.fail(task, claim.token, {
          code,
          message: 'Processing attempt ended without a verified committed result',
          retryable: code === 'PROCESSOR_UNAVAILABLE' || code === 'PERSISTENCE_FAILED',
        });
        logger.warn(
          { jobId: task.jobId, documentId: task.documentId, unitId: task.unitId, code },
          'Processing unit failed',
        );
      }
    } finally {
      if (watcher) clearInterval(watcher);
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        slot,
        owner,
      );
    }
  };
}
