import { createHash, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { batchRequestSchema } from '@docintel/contracts';
import type { DocumentFormat } from '@docintel/contracts';
import { inOrganization, Prisma } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import type { Storage } from '../adapters/storage.js';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import { inspectSignature, mediaTypes } from '../file-signatures.js';
import type { PipelineService } from './pipeline.js';
import { createRun, lockJob, sourceKey } from './pipeline.js';

class UploadMeter extends Transform {
  count = 0;
  readonly hash = createHash('sha256');
  format: DocumentFormat | undefined;
  private header = Buffer.alloc(0);
  constructor(
    private readonly maximum: number,
    private readonly expected: number,
  ) {
    super({ highWaterMark: 65536 });
  }
  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ) {
    try {
      this.count += chunk.length;
      if (this.count > this.maximum)
        throw new AppError(413, 'FILE_TOO_LARGE', 'File exceeds the configured byte limit');
      if (this.count > this.expected)
        throw new AppError(422, 'SIZE_MISMATCH', 'Actual file exceeds its declared length');
      this.hash.update(chunk);
      if (this.format) this.push(chunk);
      else {
        const needed = Math.min(chunk.length, 8192 - this.header.length);
        this.header = Buffer.concat([this.header, chunk.subarray(0, needed)]);
        if (this.header.length === 8192) {
          this.format = inspectSignature(this.header);
          this.push(this.header);
          this.header = Buffer.alloc(0);
          if (needed < chunk.length) this.push(chunk.subarray(needed));
        }
      }
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error('UPLOAD_ERROR'));
    }
  }
  override _flush(callback: (error?: Error | null) => void) {
    try {
      if (this.count !== this.expected)
        throw new AppError(422, 'SIZE_MISMATCH', 'Actual file length does not match the manifest');
      if (!this.format) {
        this.format = inspectSignature(this.header);
        this.push(this.header);
      }
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error('UPLOAD_ERROR'));
    }
  }
}

export class UploadService {
  private activeUploads = 0;
  constructor(
    private readonly db: PrismaClient,
    private readonly storage: Storage,
    private readonly config: Config,
    private readonly pipeline: PipelineService,
  ) {}

  async createBatch(
    organizationId: string,
    actorId: string,
    requestId: string,
    key: string,
    input: unknown,
  ) {
    const manifest = batchRequestSchema.parse(input);
    if (manifest.files.length > this.config.MAX_FILES_PER_BATCH)
      throw new AppError(413, 'BATCH_FILE_LIMIT', 'Too many files in this batch');
    const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const execute = () =>
      inOrganization(this.db, organizationId, async (tx) => {
        const existing = await tx.uploadBatch.findUnique({
          where: {
            organizationId_createdById_idempotencyKey: {
              organizationId,
              createdById: actorId,
              idempotencyKey: key,
            },
          },
        });
        if (existing) {
          if (existing.manifestHash !== digest)
            throw new AppError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'This key was used for a different file manifest',
            );
          return existing.id;
        }
        const batch = await tx.uploadBatch.create({
          data: {
            organizationId,
            createdById: actorId,
            idempotencyKey: key,
            manifestHash: digest,
            status: 'uploading',
          },
        });
        let admitted = 0;
        for (const file of manifest.files) {
          const id = randomUUID();
          const objectKey = sourceKey(organizationId, id);
          const rejection =
            file.byteLength > this.config.MAX_FILE_BYTES
              ? 'FILE_TOO_LARGE'
              : admitted + file.byteLength > this.config.MAX_BATCH_BYTES
                ? 'BATCH_SIZE_LIMIT'
                : null;
          if (!rejection) admitted += file.byteLength;
          const expires = new Date(Date.now() + this.config.UPLOAD_START_TTL_MS);
          await tx.document.create({
            data: {
              id,
              organizationId,
              uploadBatchId: batch.id,
              uploadClientId: file.clientId,
              name: file.name,
              mediaType: 'application/octet-stream',
              expectedByteLength: BigInt(file.byteLength),
              sourceKey: objectKey,
              uploadStatus: rejection ? 'rejected' : 'pending',
              uploadError: rejection
                ? {
                    code: rejection,
                    message: 'Declared file/batch size exceeds configured limits',
                    retryable: false,
                  }
                : Prisma.DbNull,
              uploadLeaseExpiresAt: expires,
            },
          });
          const job = await createRun(
            tx,
            this.config,
            organizationId,
            id,
            requestId,
            1,
            `upload:${id}`,
            expires,
          );
          await tx.objectCleanup.create({
            data: {
              organizationId,
              documentId: id,
              jobId: job.id,
              objectKey,
              reason: 'unsealed_upload',
              notBefore: expires,
            },
          });
          if (rejection) {
            await tx.processingUnit.updateMany({
              where: { organizationId, jobId: job.id },
              data: {
                status: 'failed',
                finishedAt: new Date(),
                failure: {
                  code: rejection,
                  message: 'File was rejected at admission',
                  retryable: false,
                },
              },
            });
            await tx.processingJob.update({
              where: { id: job.id },
              data: {
                status: 'failed',
                errorCode: rejection,
                finishedAt: new Date(),
                failure: {
                  code: rejection,
                  message: 'File was rejected at admission',
                  retryable: false,
                },
              },
            });
            await tx.document.update({ where: { id }, data: { status: 'failed' } });
            await tx.outboxDispatchRecord.updateMany({
              where: { organizationId, jobId: job.id },
              data: { deliveredAt: new Date() },
            });
          }
        }
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            requestId,
            action: 'upload.batch.created',
            resourceId: batch.id,
            metadata: { files: manifest.files.length },
          },
        });
        return batch.id;
      });
    let id: string;
    try {
      id = await execute();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        id = await execute();
      else throw error;
    }
    return this.batch(organizationId, id);
  }

  async batch(organizationId: string, id: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const batch = await tx.uploadBatch.findFirst({
        where: { id, organizationId },
        select: { id: true, createdAt: true },
      });
      if (!batch) throw new AppError(404, 'NOT_FOUND', 'Upload batch not found');
      const files = await tx.document.findMany({
        where: { organizationId, uploadBatchId: id, deletedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          uploadClientId: true,
          name: true,
          expectedByteLength: true,
          byteLength: true,
          uploadStatus: true,
          uploadError: true,
          status: true,
          reviewStatus: true,
          format: true,
          sha256: true,
          identicalContentToId: true,
          currentJobId: true,
          currentJob: {
            select: { status: true, errorCode: true, failure: true, discoveryComplete: true },
          },
        },
      });
      return {
        ...batch,
        status: files.some((file) => ['pending', 'receiving'].includes(file.uploadStatus))
          ? 'uploading'
          : 'complete',
        files,
      };
    });
  }

  private async claimUpload(tx: Transaction, organizationId: string, documentId: string) {
    const doc = await tx.document.findFirst({
      where: { id: documentId, organizationId, deletedAt: null },
    });
    if (!doc?.currentJobId) throw new AppError(404, 'NOT_FOUND', 'Upload document not found');
    const job = await lockJob(tx, organizationId, doc.currentJobId);
    const current = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
    if (current.uploadStatus === 'stored') return { document: current, token: null, jobId: job.id };
    if (job.cancelRequestedAt)
      throw new AppError(409, 'CANCELLED', 'The processing run was cancelled');
    if (current.expectedByteLength > BigInt(this.config.MAX_FILE_BYTES))
      throw new AppError(413, 'FILE_TOO_LARGE', 'File exceeds configured limits');
    if (
      current.uploadStatus === 'receiving' &&
      current.uploadLeaseExpiresAt &&
      current.uploadLeaseExpiresAt > new Date()
    )
      throw new AppError(409, 'UPLOAD_IN_PROGRESS', 'Another request owns this upload lease');
    if (
      current.uploadStatus === 'pending' &&
      current.uploadLeaseExpiresAt &&
      current.uploadLeaseExpiresAt < new Date()
    )
      throw new AppError(409, 'UPLOAD_EXPIRED', 'Create a new batch for an expired upload');
    if (
      current.uploadError &&
      typeof current.uploadError === 'object' &&
      !Array.isArray(current.uploadError) &&
      current.uploadError['code'] === 'BATCH_SIZE_LIMIT'
    )
      throw new AppError(413, 'BATCH_SIZE_LIMIT', 'File was not admitted to this batch');
    const token = randomUUID();
    const expires = new Date(Date.now() + this.config.UPLOAD_TIMEOUT_MS);
    // Each transfer owns a fresh key; cleanup of an interrupted transfer cannot delete a retry.
    const objectKey = sourceKey(organizationId, documentId);
    const updated = await tx.document.update({
      where: { id: documentId },
      data: {
        sourceKey: objectKey,
        uploadStatus: 'receiving',
        uploadLeaseToken: token,
        uploadLeaseExpiresAt: expires,
        uploadError: Prisma.DbNull,
      },
    });
    await tx.processingJob.update({
      where: { id: job.id },
      data: { status: 'queued', failure: Prisma.DbNull, errorCode: null, finishedAt: null },
    });
    await tx.processingAttempt.updateMany({
      where: { organizationId, jobId: job.id, status: 'running' },
      data: {
        status: 'failed',
        finishedAt: new Date(),
        errorCode: 'UPLOAD_REPLACED',
        failure: {
          code: 'UPLOAD_REPLACED',
          message: 'Expired unsealed transfer was replaced',
          retryable: false,
        },
      },
    });
    await tx.processingUnit.updateMany({
      where: { organizationId, jobId: job.id, stage: 'probe' },
      data: {
        status: 'queued',
        failure: Prisma.DbNull,
        availableAt: expires,
        leaseToken: null,
        leaseExpiresAt: null,
        dispatchGeneration: { increment: 1 },
        attemptCount: 0,
      },
    });
    await tx.outboxDispatchRecord.updateMany({
      where: { organizationId, jobId: job.id },
      data: { deliveredAt: null, publishedAt: null, availableAt: expires },
    });
    await tx.objectCleanup.create({
      data: {
        organizationId,
        documentId,
        jobId: job.id,
        objectKey,
        reason: 'unsealed_upload',
        notBefore: new Date(expires.getTime() + 5000),
      },
    });
    return { document: updated, token, jobId: job.id };
  }

  async receive(
    organizationId: string,
    documentId: string,
    actorId: string,
    requestId: string,
    request: IncomingMessage,
  ) {
    if (this.activeUploads >= this.config.MAX_CONCURRENT_UPLOADS)
      throw new AppError(429, 'UPLOAD_CAPACITY', 'Upload capacity is busy; retry this file');
    this.activeUploads++;
    let claim: Awaited<ReturnType<UploadService['claimUpload']>> | undefined;
    let meter: UploadMeter | undefined;
    let transfer: ReturnType<Storage['streamUpload']> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let watcher: ReturnType<typeof setInterval> | undefined;
    let watching = false;
    try {
      claim = await inOrganization(this.db, organizationId, (tx) =>
        this.claimUpload(tx, organizationId, documentId),
      );
      if (!claim.token) {
        request.resume();
        return this.document(organizationId, documentId);
      }
      meter = new UploadMeter(
        this.config.MAX_FILE_BYTES,
        Number(claim.document.expectedByteLength),
      );
      transfer = this.storage.streamUpload(claim.document.sourceKey!, meter);
      const activeMeter = meter;
      const abort = () =>
        activeMeter.destroy(
          new AppError(422, 'UPLOAD_ABORTED', 'Upload connection ended before completion'),
        );
      request.once('aborted', abort);
      request.once('error', abort);
      deadline = setTimeout(
        () =>
          activeMeter.destroy(
            new AppError(408, 'UPLOAD_TIMEOUT', 'Upload exceeded its duration limit'),
          ),
        this.config.UPLOAD_TIMEOUT_MS,
      );
      watcher = setInterval(() => {
        if (watching) return;
        watching = true;
        void inOrganization(this.db, organizationId, (tx) =>
          tx.processingJob.findUnique({ where: { id: claim!.jobId }, select: { status: true } }),
        )
          .then((job) => {
            if (job?.status === 'cancelled')
              activeMeter.destroy(new AppError(409, 'CANCELLED', 'Upload was cancelled'));
          })
          .catch(() =>
            activeMeter.destroy(
              new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Upload state cannot be verified'),
            ),
          )
          .finally(() => {
            watching = false;
          });
      }, 1000);
      request.pipe(meter);
      const stored = await transfer.done();
      request.removeListener('aborted', abort);
      request.removeListener('error', abort);
      if (!stored.VersionId || !meter.format)
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Versioned source was not sealed');
      const digest = meter.hash.digest('hex');
      const format = meter.format;
      const byteLength = meter.count;
      const sourceVersion = stored.VersionId;
      const accepted = await inOrganization(this.db, organizationId, async (tx) => {
        const job = await lockJob(tx, organizationId, claim!.jobId);
        const document = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
        if (job.cancelRequestedAt || document.uploadLeaseToken !== claim!.token) return false;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId + ':' + digest}, 0))`;
        const identical = await tx.document.findFirst({
          where: {
            organizationId,
            sha256: digest,
            uploadStatus: 'stored',
            deletedAt: null,
            id: { not: documentId },
          },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        await tx.document.update({
          where: { id: documentId },
          data: {
            uploadStatus: 'stored',
            uploadLeaseToken: null,
            uploadLeaseExpiresAt: null,
            sourceVersion,
            sha256: digest,
            byteLength: BigInt(byteLength),
            mediaType: mediaTypes[format],
            format,
            identicalContentToId: identical?.id ?? null,
          },
        });
        await tx.processingJob.update({
          where: { id: job.id },
          data: {
            sourceKey: document.sourceKey,
            sourceVersion,
            sourceHash: digest,
            sourceBytes: BigInt(byteLength),
          },
        });
        await tx.processingUnit.updateMany({
          where: { organizationId, jobId: job.id, stage: 'probe' },
          data: { inputChecksum: digest, availableAt: new Date() },
        });
        await tx.outboxDispatchRecord.updateMany({
          where: { organizationId, jobId: job.id },
          data: { availableAt: new Date(), publishedAt: null },
        });
        await tx.objectCleanup.updateMany({
          where: { organizationId, objectKey: document.sourceKey! },
          data: { status: 'retained' },
        });
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            requestId,
            documentId,
            jobId: job.id,
            action: 'upload.source.sealed',
            resourceId: documentId,
            metadata: {
              sha256: digest,
              byteLength,
              format,
              identicalContentToId: identical?.id ?? null,
            },
          },
        });
        return true;
      });
      if (!accepted)
        throw new AppError(
          409,
          'CANCELLED',
          'Upload result was fenced by cancellation or another attempt',
        );
      return this.document(organizationId, documentId);
    } catch (error) {
      if (meter) {
        request.unpipe(meter);
        meter.destroy();
        request.resume();
      }
      if (transfer) await transfer.abort().catch(() => undefined);
      const failure = {
        code: error instanceof AppError ? error.code : 'STORAGE_UNAVAILABLE',
        message: error instanceof AppError ? error.message : 'Object storage upload failed',
        retryable: !(error instanceof AppError) || [408, 503].includes(error.status),
      };
      if (claim?.token)
        await inOrganization(this.db, organizationId, async (tx) => {
          const job = await lockJob(tx, organizationId, claim!.jobId);
          const updated = await tx.document.updateMany({
            where: { id: documentId, organizationId, uploadLeaseToken: claim!.token },
            data: {
              uploadStatus: job.status === 'cancelled' ? 'cancelled' : 'rejected',
              uploadError: failure,
              uploadLeaseToken: null,
              uploadLeaseExpiresAt: null,
            },
          });
          if (updated.count) {
            await tx.objectCleanup.updateMany({
              where: { organizationId, objectKey: claim!.document.sourceKey! },
              data: { status: 'pending', notBefore: new Date() },
            });
            if (job.status !== 'cancelled') {
              await tx.processingUnit.updateMany({
                where: { organizationId, jobId: job.id },
                data: { status: 'failed', failure, finishedAt: new Date() },
              });
              await tx.processingJob.update({
                where: { id: job.id },
                data: {
                  status: 'failed',
                  failure,
                  errorCode: failure.code,
                  finishedAt: new Date(),
                },
              });
              await tx.document.update({ where: { id: documentId }, data: { status: 'failed' } });
              await tx.outboxDispatchRecord.updateMany({
                where: { organizationId, jobId: job.id },
                data: { deliveredAt: new Date() },
              });
            }
            await tx.auditEvent.create({
              data: {
                organizationId,
                actorId,
                requestId,
                jobId: job.id,
                documentId,
                action: 'upload.failed',
                resourceId: documentId,
                metadata: { code: failure.code },
              },
            });
          }
        });
      throw error instanceof AppError
        ? error
        : new AppError(503, 'STORAGE_UNAVAILABLE', 'Object storage upload failed');
    } finally {
      if (deadline) clearTimeout(deadline);
      if (watcher) clearInterval(watcher);
      this.activeUploads--;
    }
  }

  async document(organizationId: string, documentId: string) {
    const document = await inOrganization(this.db, organizationId, (tx) =>
      tx.document.findFirst({
        where: { id: documentId, organizationId, deletedAt: null },
        select: {
          id: true,
          name: true,
          uploadBatchId: true,
          uploadStatus: true,
          uploadError: true,
          byteLength: true,
          sha256: true,
          format: true,
          status: true,
          reviewStatus: true,
          identicalContentToId: true,
          currentJobId: true,
          createdAt: true,
        },
      }),
    );
    if (!document) throw new AppError(404, 'NOT_FOUND', 'Document not found');
    return {
      ...document,
      job: document.currentJobId
        ? await this.pipeline.detail(organizationId, document.currentJobId)
        : null,
    };
  }

  async artifact(organizationId: string, id: string) {
    const artifact = await inOrganization(this.db, organizationId, (tx) =>
      tx.artifact.findFirst({ where: { id, organizationId, document: { deletedAt: null } } }),
    );
    if (!artifact) throw new AppError(404, 'NOT_FOUND', 'Artifact not found');
    return this.storage.readObject(artifact.objectKey, artifact.objectVersion);
  }
}
