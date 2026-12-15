import type { RequestHandler } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '@docintel/business';
import type { ZodType } from 'zod';

export function validateBody(schema: ZodType): RequestHandler {
  return (req, res, next) => {
    res.locals.validatedBody = schema.parse(req.body);
    next();
  };
}
export function withRevisionPrecondition(req: Request): unknown {
  const header = req.header('if-match');
  if (header === undefined) return req.body;
  const revision = Number(
    z
      .string()
      .regex(/^"(0|[1-9]\d{0,9})"$/)
      .parse(header)
      .slice(1, -1),
  );
  const body = z.record(z.string(), z.unknown()).parse(req.body);
  if (body['expectedRevision'] !== undefined && body['expectedRevision'] !== revision)
    throw new AppError(400, 'CONFLICTING_PRECONDITION', 'If-Match and expectedRevision must agree');
  return { ...body, expectedRevision: revision };
}
