import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { localAccessTokenRequestSchema } from '@docintel/contracts';
import type { AuthenticationService } from '@docintel/business';
import { accessTokenControllers } from '../controllers/access-token.js';
import { publicContracts } from '../middleware/contracts.js';
import { validateBody } from '../middleware/validation.js';

export function accessTokenRoutes(authentication: AuthenticationService) {
  const router = Router();
  const controller = accessTokenControllers(authentication);
  router.get('/auth/access-token', publicContracts, controller.configuration);
  router.post(
    '/auth/access-token',
    controller.requireEnabled,
    rateLimit({
      windowMs: 60000,
      limit: 10,
      skipSuccessfulRequests: true,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) =>
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many token requests. Try again in one minute.',
            requestId: res.locals.requestId,
          },
        }),
    }),
    publicContracts,
    validateBody(localAccessTokenRequestSchema),
    controller.issue,
  );
  return router;
}
