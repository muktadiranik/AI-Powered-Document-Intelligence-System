import type { RequestHandler } from 'express';
import { apiErrorSchema, uuidSchema } from '@docintel/contracts';
import { AppError, serializeForApi, logContext } from '@docintel/business';
import { findOperation } from '../http-contracts.js';
/** Validate both directions without returning invalid data or misclassifying response errors as client faults. */
export const publicContracts: RequestHandler = (req, res, next) => {
  const operation = findOperation(req.method, req.path);
  const context = logContext.getStore(),
    resource = /^\/(documents|jobs)\/([^/]+)/.exec(req.path);
  if (context && resource && uuidSchema.safeParse(resource[2]).success) {
    if (resource[1] === 'documents') context.documentId = resource[2]!;
    else context.jobId = resource[2]!;
  }
  if (operation?.roles && !operation.roles.includes(res.locals.identity.role))
    throw new AppError(403, 'FORBIDDEN', 'Your role does not permit this action');
  if (operation?.key) uuidSchema.parse(req.header('idempotency-key'));
  if (operation?.query) operation.query.parse(req.query);
  if (operation?.body) operation.body.parse(req.body);
  res.setHeader('Cache-Control', 'private, no-store');
  const send = res.json.bind(res);
  res.json = (value: unknown) => {
    const serialized = serializeForApi(value);
    if (
      serialized &&
      typeof serialized === 'object' &&
      'kind' in serialized &&
      'leaseToken' in serialized
    ) {
      for (const key of [
        'leaseToken',
        'leaseExpiresAt',
        'sourceKey',
        'sourceVersion',
        'options',
        'idempotencyKey',
      ])
        delete (serialized as Record<string, unknown>)[key];
    }
    const schema = res.statusCode >= 400 ? apiErrorSchema : operation?.response;
    const result = schema?.safeParse(serialized);
    if (result && !result.success)
      throw new AppError(500, 'INVALID_RESPONSE', 'Response failed the versioned API contract');
    if (res.statusCode === 202 && serialized && typeof serialized === 'object') {
      const data = serialized as Record<string, unknown>,
        jobId = data['processingJobId'] ?? data['jobId'] ?? data['queryJobId'] ?? data['id'];
      if (typeof jobId === 'string' && uuidSchema.safeParse(jobId).success)
        res.location(`/api/v1/jobs/${jobId}`);
    }
    // Keep additional documented metadata; validation must not accidentally drop progress or job IDs.
    return send(serialized);
  };
  next();
};
