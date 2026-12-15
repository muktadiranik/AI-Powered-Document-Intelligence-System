import type { RequestHandler } from 'express';
import { z } from 'zod';
import { uuidSchema, profileQuerySchema, pageQuerySchema } from '@docintel/contracts';
import { serializeForApi } from '@docintel/business';
import type { ReconciliationService, CorrectionService } from '@docintel/business';
import { withRevisionPrecondition } from '../middleware/validation.js';
export function reconciliationControllers(
  service: ReconciliationService,
  corrections: CorrectionService,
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
    createProfile: wrap(
      (req, res) =>
        service.createProfile(
          res.locals.identity.organizationId,
          res.locals.identity.userId,
          res.locals.requestId,
          req.body,
        ),
      201,
    ),
    profiles: wrap(async (req, res) => {
      const query = profileQuerySchema.parse(req.query),
        items = await service.listProfiles(
          res.locals.identity.organizationId,
          query.after,
          query.limit,
        );
      if (items.length > query.limit) res.setHeader('X-Next-Cursor', items[query.limit - 1]!.id);
      return items.slice(0, query.limit);
    }),
    start: wrap(
      (req, res) =>
        service.start(
          res.locals.identity.organizationId,
          res.locals.identity.userId,
          res.locals.requestId,
          uuidSchema.parse(req.header('idempotency-key')),
          req.body,
        ),
      202,
    ),
    detail: wrap((req, res) =>
      service.detail(res.locals.identity.organizationId, uuidSchema.parse(req.params['id'])),
    ),
    results: wrap((req, res) =>
      service.results(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        uuidSchema.optional().parse(req.query['after']),
        pageQuerySchema.parse(req.query).limit,
      ),
    ),
    recalculate: wrap((req, res) => {
      z.object({ useLatestSources: z.literal(true) })
        .strict()
        .parse(req.body);
      return service.recalculate(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        res.locals.identity.userId,
        res.locals.requestId,
        uuidSchema.parse(req.header('idempotency-key')),
      );
    }, 202),
    correct: wrap(
      (req, res) =>
        corrections.correct(
          res.locals.identity.organizationId,
          uuidSchema.parse(req.params['id']),
          res.locals.identity.userId,
          res.locals.requestId,
          withRevisionPrecondition(req),
          uuidSchema.optional().parse(req.header('idempotency-key')),
        ),
      201,
    ),
  };
}
