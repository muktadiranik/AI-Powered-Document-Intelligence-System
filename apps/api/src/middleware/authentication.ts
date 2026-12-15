import type { RequestHandler } from 'express';
import type { AuthenticationService } from '@docintel/business';
import { AppError, logContext } from '@docintel/business';
import type { Role } from '@docintel/contracts';

export function authenticate(service: AuthenticationService): RequestHandler {
  return async (req, res, next) => {
    res.locals.identity = await service.authenticate(
      req.header('authorization'),
      req.header('x-organization-id'),
    );
    const context = logContext.getStore();
    if (context) context.organizationId = res.locals.identity.organizationId;
    next();
  };
}
export function requireRoles(...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    if (!roles.includes(res.locals.identity.role))
      throw new AppError(403, 'FORBIDDEN', 'Your role does not permit this action');
    next();
  };
}
