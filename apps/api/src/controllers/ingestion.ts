import type { Readable } from 'node:stream';
import { pipeline as streamPipeline } from 'node:stream/promises';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { uuidSchema, reasonSchema, runHistoryQuerySchema } from '@docintel/contracts';
import { serializeForApi, AppError, logContext } from '@docintel/business';
import type { PipelineService, UploadService } from '@docintel/business';

export function ingestionControllers(uploads: UploadService, pipeline: PipelineService) {
  const handler =
    (
      work: (
        req: Parameters<RequestHandler>[0],
        res: Parameters<RequestHandler>[1],
      ) => Promise<unknown>,
      status = 200,
    ): RequestHandler =>
    async (req, res) => {
      res.status(status).json(serializeForApi(await work(req, res)));
    };
  const id = (value: unknown) => uuidSchema.parse(value);
  const cursor = z.string().max(200).optional();
  return {
    history: handler((req, res) => {
      const query = runHistoryQuerySchema.parse(req.query);
      return pipeline.history(
        res.locals.identity.organizationId,
        id(req.params['id']),
        query.after,
        query.limit,
      );
    }),
    createBatch: handler(
      (req, res) =>
        uploads.createBatch(
          res.locals.identity.organizationId,
          res.locals.identity.userId,
          res.locals.requestId,
          id(req.header('idempotency-key')),
          req.body,
        ),
      201,
    ),
    batch: handler((req, res) =>
      uploads.batch(res.locals.identity.organizationId, id(req.params['id'])),
    ),
    upload: handler((req, res) => {
      if (req.header('content-type')?.split(';')[0] !== 'application/octet-stream')
        throw new AppError(415, 'CONTENT_TYPE', 'File content requires application/octet-stream');
      const documentId = id(req.params['id']);
      const context = logContext.getStore();
      if (context) context.documentId = documentId;
      return uploads.receive(
        res.locals.identity.organizationId,
        documentId,
        res.locals.identity.userId,
        res.locals.requestId,
        req,
      );
    }),
    document: handler((req, res) =>
      uploads.document(res.locals.identity.organizationId, id(req.params['id'])),
    ),
    job: handler((req, res) =>
      pipeline.detail(res.locals.identity.organizationId, id(req.params['id'])),
    ),
    units: handler((req, res) =>
      pipeline.listUnits(
        res.locals.identity.organizationId,
        id(req.params['id']),
        cursor.parse(req.query['after']),
      ),
    ),
    cancel: handler((req, res) =>
      pipeline.cancel(
        res.locals.identity.organizationId,
        id(req.params['id']),
        res.locals.identity.userId,
        res.locals.requestId,
        reasonSchema.parse(req.body).reason,
      ),
    ),
    retry: handler(
      (req, res) =>
        pipeline.retryFailed(
          res.locals.identity.organizationId,
          id(req.params['id']),
          res.locals.identity.userId,
          res.locals.requestId,
          reasonSchema.parse(req.body).reason,
          req.params['unitId'] ? id(req.params['unitId']) : undefined,
          cursor.parse(req.header('idempotency-key')),
        ),
      202,
    ),
    reprocess: handler(
      (req, res) =>
        pipeline.reprocess(
          res.locals.identity.organizationId,
          id(req.params['id']),
          res.locals.identity.userId,
          res.locals.requestId,
          id(req.header('idempotency-key')),
          reasonSchema.parse(req.body).reason,
        ),
      202,
    ),
    artifact: (async (req, res) => {
      const stored = await uploads.artifact(
        res.locals.identity.organizationId,
        id(req.params['id']),
      );
      if (!stored.Body)
        throw new AppError(503, 'ARTIFACT_UNAVAILABLE', 'Artifact content is unavailable');
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      await streamPipeline(stored.Body as Readable, res);
    }) satisfies RequestHandler,
  };
}
