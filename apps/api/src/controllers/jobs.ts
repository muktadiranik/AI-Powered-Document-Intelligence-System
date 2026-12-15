import type { RequestHandler } from 'express';
import { uuidSchema } from '@docintel/contracts';
import { serializeForApi, logContext } from '@docintel/business';
import type { JobService } from '@docintel/business';

export function requestCheckController(service: JobService): RequestHandler {
  return async (req, res) => {
    const key = uuidSchema.parse(req.header('idempotency-key'));
    const { organizationId, userId } = res.locals.identity;
    const job = await service.requestCheck(
      organizationId,
      userId,
      res.locals.requestId,
      `${userId}:infrastructure_check:${key}`,
    );
    const context = logContext.getStore();
    if (context) context.jobId = job.id;
    res.status(202).location(`/api/v1/jobs/${job.id}`).json(serializeForApi(job));
  };
}
export function getJobController(service: JobService): RequestHandler {
  return async (req, res) => {
    const id = uuidSchema.parse(req.params['id']);
    const context = logContext.getStore();
    if (context) context.jobId = id;
    const job = await service.get(res.locals.identity.organizationId, id);
    res.json(serializeForApi(job));
  };
}
