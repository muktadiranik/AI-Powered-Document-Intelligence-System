import type { RequestHandler } from 'express';
import { AppError } from '@docintel/business';
import type { AuthenticationService } from '@docintel/business';

export function accessTokenControllers(authentication: AuthenticationService) {
  const configuration: RequestHandler = (_req, res) => {
    res.json(authentication.localTokenConfiguration());
  };
  const requireEnabled: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Pragma', 'no-cache');
    if (!authentication.localTokenConfiguration().enabled)
      throw new AppError(404, 'LOCAL_TOKEN_UNAVAILABLE', 'Local token generation is unavailable');
    next();
  };
  const issue: RequestHandler = async (_req, res) => {
    res.json(await authentication.issueLocalAccessToken(res.locals.validatedBody));
  };
  return { configuration, requireEnabled, issue };
}
