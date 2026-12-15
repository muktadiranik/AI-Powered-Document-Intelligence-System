import type { RequestHandler } from 'express';
import { extractionStartSchema, uuidSchema } from '@docintel/contracts';
import { serializeForApi } from '@docintel/business';
import type { InvoiceExtractionService } from '@docintel/business';
export function invoiceControllers(service: InvoiceExtractionService) {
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
    start: wrap(
      (req, res) =>
        service.start(
          res.locals.identity.organizationId,
          uuidSchema.parse(req.params['id']),
          extractionStartSchema.parse(req.body).sourceJobId,
          res.locals.identity.userId,
          res.locals.requestId,
          uuidSchema.parse(req.header('idempotency-key')),
        ),
      202,
    ),
    detail: wrap((req, res) =>
      service.detail(res.locals.identity.organizationId, uuidSchema.parse(req.params['id'])),
    ),
    results: wrap(async (req, res) => {
      const items = await service.invoices(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        uuidSchema.optional().parse(req.query['after']),
      );
      if (items.length === 20) res.setHeader('X-Next-Cursor', items.at(-1)!.id);
      return items.map((v) => ({
        ...v,
        relatedCollectionLimit: 100,
        relatedCollectionEndpoints: {
          lineItems: `/api/v1/extraction-versions/${v.id}/line-items`,
          evidence: `/api/v1/extraction-versions/${v.id}/evidence`,
          findings: `/api/v1/extraction-versions/${v.id}/findings`,
        },
      }));
    }),
    cancel: wrap((req, res) =>
      service.cancel(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        res.locals.identity.userId,
        res.locals.requestId,
      ),
    ),
  };
}
