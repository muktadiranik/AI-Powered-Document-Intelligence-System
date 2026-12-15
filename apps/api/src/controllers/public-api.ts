import type { RequestHandler } from 'express';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { uuidSchema, reviewRequestSchema, reindexRequestSchema } from '@docintel/contracts';
import { serializeForApi, AppError } from '@docintel/business';
import type { PublicApiService, SearchService, Collection } from '@docintel/business';
import { withRevisionPrecondition } from '../middleware/validation.js';
export function publicApiControllers(
  service: PublicApiService,
  search: SearchService,
  fileTimeoutMs = 60000,
) {
  const wrap =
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
  return {
    resultReviews: wrap((req, res) =>
      service.resultReviews(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        uuidSchema.parse(req.params['resultId']),
        req.query,
      ),
    ),
    reviewResult: wrap(
      (req, res) =>
        service.reviewResult(
          res.locals.identity.organizationId,
          uuidSchema.parse(req.params['id']),
          uuidSchema.parse(req.params['resultId']),
          res.locals.identity.userId,
          res.locals.requestId,
          uuidSchema.parse(req.header('idempotency-key')),
          req.body,
        ),
      201,
    ),
    list: (kind: Collection, parent = false) =>
      wrap((req, res) =>
        service.list(
          res.locals.identity.organizationId,
          kind,
          req.query,
          parent ? uuidSchema.parse(req.params['id']) : undefined,
        ),
      ),
    detail: (kind: 'invoice' | 'version') =>
      wrap(async (req, res) => {
        const value = await service.detail(
          res.locals.identity.organizationId,
          kind,
          uuidSchema.parse(req.params['id']),
        );
        if (kind === 'invoice' && 'revision' in value) res.setHeader('ETag', `"${value.revision}"`);
        return value;
      }),
    review: wrap(
      (req, res) =>
        service.review(
          res.locals.identity.organizationId,
          uuidSchema.parse(req.params['id']),
          res.locals.identity.userId,
          res.locals.requestId,
          uuidSchema.parse(req.header('idempotency-key')),
          reviewRequestSchema.parse(withRevisionPrecondition(req)),
        ),
      201,
    ),
    state: wrap((req, res) =>
      search.state(res.locals.identity.organizationId, uuidSchema.parse(req.params['id'])),
    ),
    progress: wrap((req, res) =>
      service.progress(res.locals.identity.organizationId, uuidSchema.parse(req.params['id'])),
    ),
    history: wrap((req, res) =>
      service.reconciliationHistory(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        req.query,
      ),
    ),
    reindex: wrap(
      (req, res) =>
        search.reindex(
          res.locals.identity.organizationId,
          uuidSchema.parse(req.params['id']),
          res.locals.identity.userId,
          res.locals.requestId,
          uuidSchema.parse(req.header('idempotency-key')),
          reindexRequestSchema.parse(req.body).reason,
        ),
      202,
    ),
    search: (async (req, res) => {
      const result = await search.search(
        res.locals.identity.organizationId,
        res.locals.requestId,
        req.body,
      );
      res.status(result.status === 'queued' ? 202 : 200).json(result);
    }) satisfies RequestHandler,
    preview: wrap((req, res) =>
      service.preview(res.locals.identity.organizationId, uuidSchema.parse(req.params['id'])),
    ),
    original: (async (req, res) => {
      const result = await service.original(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        req.header('range'),
      );
      if (!result.stored.Body)
        throw new AppError(503, 'ORIGINAL_UNAVAILABLE', 'Object storage returned no content');
      const body = result.stored.Body as Readable;
      // Attachment + nosniff prevents untrusted uploads from becoming active same-origin content.
      res.setHeader('Content-Type', result.mediaType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(result.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      );
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Accept-Ranges', 'bytes');
      if (result.stored.ContentRange) {
        res.status(206);
        res.setHeader('Content-Range', result.stored.ContentRange);
      }
      if (result.stored.ContentLength !== undefined)
        res.setHeader('Content-Length', result.stored.ContentLength);
      if (result.sha256) res.setHeader('ETag', `"${result.sha256}"`);
      const abort = () => body.destroy();
      const deadline = setTimeout(() => {
        body.destroy();
        res.destroy();
      }, fileTimeoutMs);
      deadline.unref();
      res.on('close', abort);
      try {
        await pipeline(body, res);
      } finally {
        clearTimeout(deadline);
        res.off('close', abort);
      }
    }) satisfies RequestHandler,
  };
}
