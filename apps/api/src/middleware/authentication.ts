import type { RequestHandler } from 'express';
import type { AuthenticationService } from '@docintel/business';
import { AppError, logContext } from '@docintel/business';
import type { Role } from '@docintel/contracts';

export function authenticate(service: AuthenticationService): RequestHandler {
  return async (req, res, next) => {
    if (req.header('authorization') || !service.google.sessions.hasCookie(req.header('cookie'))) {
      res.locals.identity = await service.authenticate(
        req.header('authorization'),
        req.header('x-organization-id'),
      );
    } else {
      const sessions = service.google.sessions;
      const session = await sessions.read(
        req.header('cookie'),
        req.header('x-organization-id'),
        ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
          ? undefined
          : { origin: req.header('origin'), csrfToken: req.header('x-csrf-token') },
      );
      if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to access this resource');
      res.locals.identity = session.identity;
      res.cookie(sessions.cookieName, session.id, {
        ...sessions.cookieOptions,
        maxAge: Date.parse(session.expiresAt) - Date.now(),
      });
    }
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
