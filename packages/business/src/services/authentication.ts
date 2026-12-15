import { createRemoteJWKSet, jwtVerify } from 'jose';
import { uuidSchema } from '@docintel/contracts';
import type { Identity } from '@docintel/contracts';
import type { Config } from '../config.js';
import { inOrganization } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import { AppError } from '../errors.js';

export class AuthenticationService {
  private readonly key;
  constructor(
    private readonly config: Config,
    private readonly db: PrismaClient,
  ) {
    this.key =
      config.AUTH_MODE === 'local'
        ? new TextEncoder().encode(config.LOCAL_AUTH_SECRET)
        : createRemoteJWKSet(new URL(config.OIDC_JWKS_URL), { timeoutDuration: 3000 });
  }
  async authenticate(
    authorization: string | undefined,
    organizationHeader: string | undefined,
  ): Promise<Identity> {
    if (!authorization?.startsWith('Bearer '))
      throw new AppError(401, 'UNAUTHENTICATED', 'A bearer token is required');
    let payload;
    try {
      ({ payload } = await jwtVerify(authorization.slice(7), this.key, {
        issuer: this.config.AUTH_MODE === 'local' ? 'docintel-local' : this.config.OIDC_ISSUER,
        audience: this.config.OIDC_AUDIENCE,
        algorithms: this.config.AUTH_MODE === 'local' ? ['HS256'] : ['RS256', 'ES256'],
        requiredClaims: ['exp', 'iat', 'sub', 'iss', 'aud'],
        maxTokenAge: this.config.AUTH_MAX_TOKEN_SECONDS,
      }));
      if (
        !payload.exp ||
        !payload.iat ||
        payload.exp - payload.iat > this.config.AUTH_MAX_TOKEN_SECONDS
      )
        throw new Error('Access token lifetime exceeds policy');
    } catch {
      throw new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired access token');
    }
    const organization = uuidSchema.safeParse(organizationHeader ?? payload['organizationId']);
    if (!organization.success)
      throw new AppError(400, 'INVALID_ORGANIZATION', 'A valid organization ID is required');
    if (!payload.sub) throw new AppError(401, 'UNAUTHENTICATED', 'Token subject is required');
    const membership = await inOrganization(this.db, organization.data, (tx) =>
      tx.membership.findFirst({
        where: {
          organizationId: organization.data,
          revokedAt: null,
          user: { issuer: payload.iss!, subject: payload.sub! },
        },
        include: { user: { select: { id: true, displayName: true } } },
      }),
    );
    if (!membership)
      throw new AppError(403, 'FORBIDDEN', 'Active organization membership is required');
    return {
      userId: membership.user.id,
      organizationId: membership.organizationId,
      role: membership.role,
      displayName: membership.user.displayName,
    };
  }
}
