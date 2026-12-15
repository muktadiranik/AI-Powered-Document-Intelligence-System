import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '@docintel/business';
import type { Logger } from '@docintel/business';

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'The request could not be completed';
    if (error instanceof AppError) ({ status, code, message } = error);
    else if (error instanceof ZodError) {
      status = 400;
      code = 'INVALID_REQUEST';
      message = 'Request validation failed';
    } else if (
      error &&
      typeof error === 'object' &&
      'type' in error &&
      error.type === 'entity.too.large'
    ) {
      status = 413;
      code = 'REQUEST_TOO_LARGE';
      message = 'JSON request exceeds the endpoint size limit';
    } else if (error instanceof SyntaxError && 'body' in error) {
      status = 400;
      code = 'INVALID_JSON';
      message = 'Malformed JSON body';
    }
    if (status >= 500)
      logger.error(
        { code, errorType: error instanceof Error ? error.name : 'unknown' },
        'Request failed',
      );
    res.status(status).json({ error: { code, message, requestId: res.locals.requestId } });
  };
}
