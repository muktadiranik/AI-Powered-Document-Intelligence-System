import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { uuidSchema } from '@docintel/contracts';
import { logContext } from '@docintel/business';
import type { Logger } from '@docintel/business';

export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const provided = uuidSchema.safeParse(req.header('x-request-id'));
    const requestId = provided.success ? provided.data : randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    logContext.run({ requestId }, () => {
      const start = performance.now();
      res.on('finish', () =>
        logger.info(
          {
            method: req.method,
            path: req.route?.path ?? 'unmatched',
            status: res.statusCode,
            elapsedMs: Math.round(performance.now() - start),
          },
          'HTTP request completed',
        ),
      );
      next();
    });
  };
}
