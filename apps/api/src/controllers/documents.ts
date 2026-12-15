import type { RequestHandler } from 'express';
import { documentQuerySchema } from '@docintel/contracts';
import { serializeForApi } from '@docintel/business';
import type { DocumentService } from '@docintel/business';

export function listDocumentsController(service: DocumentService): RequestHandler {
  return async (req, res) => {
    const query = documentQuerySchema.parse(req.query);
    const items = await service.list(res.locals.identity.organizationId, query.limit);
    res.json(serializeForApi({ items }));
  };
}
