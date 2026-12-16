import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { AppError } from '@docintel/business';
import type { AuthenticationService, Config } from '@docintel/business';
import { publicContracts } from '../middleware/contracts.js';

export function googleAuthenticationRoutes(service: AuthenticationService, config?: Config) {
  const router = Router();
  router.get('/auth/config', publicContracts, (_req, res) =>
    res.json(service.google.configuration()),
  );
  router.use('/auth/google', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  router.use(
    '/auth/google',
    rateLimit({
      windowMs: 60000,
      limit: 20,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) =>
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many Google sign-in attempts',
            requestId: res.locals.requestId,
          },
        }),
    }),
  );
  router.use('/auth/google', (req, _res, next) => {
    if (!req.header('origin') || !config?.corsOrigins.includes(req.header('origin')!))
      throw new AppError(
        403,
        'LOGIN_ORIGIN_FORBIDDEN',
        'Google sign-in requires an allowed browser origin',
      );
    next();
  });
  router.post('/auth/google/challenge', publicContracts, async (req, res) =>
    res.json(await service.google.challenge(req.body)),
  );
  router.post('/auth/google/session', publicContracts, async (req, res) =>
    res.json(await service.google.signIn(req.body, res.locals.requestId)),
  );
  return router;
}
