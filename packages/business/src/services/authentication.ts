import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createHash, timingSafeEqual } from 'node:crypto';
import { uuidSchema, localAccessTokenRequestSchema, roleSchema } from '@docintel/contracts';
import type { Identity } from '@docintel/contracts';
import type { Config } from '../config.js';
import { inOrganization } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import { AppError } from '../errors.js';
import { signLocalAccessToken } from '../auth/local-token.js';
import { GoogleAuthenticationService } from './google-authentication.js';
import type { GoogleAuthenticationOptions } from './google-authentication.js';

export class AuthenticationService {
  private readonly key;
  readonly google: GoogleAuthenticationService;
  constructor(
    private readonly config: Config,
    private readonly db: PrismaClient,
    googleOptions: GoogleAuthenticationOptions = {},
  ) {
    this.key =
      config.AUTH_MODE === 'local'
        ? new TextEncoder().encode(config.LOCAL_AUTH_SECRET)
        : config.AUTH_MODE === 'oidc'
          ? createRemoteJWKSet(new URL(config.OIDC_JWKS_URL), { timeoutDuration: 3000 })
          : undefined;
    this.google = new GoogleAuthenticationService(config, db, googleOptions);
  }
  localTokenConfiguration() {
    const enabled =
      this.config.AUTH_MODE === 'local' &&
      this.config.NODE_ENV !== 'production' &&
      this.config.LOCAL_AUTH_ENABLED === 'true' &&
      this.config.LOCAL_TOKEN_ACCESS_CODE.length >= 32;
    return {
      enabled,
      roles: enabled ? roleSchema.options : [],
      expiresIn: this.config.AUTH_MAX_TOKEN_SECONDS,
    };
  }
  async issueLocalAccessToken(input: unknown) {
    if (!this.localTokenConfiguration().enabled)
      throw new AppError(404, 'LOCAL_TOKEN_UNAVAILABLE', 'Local token generation is unavailable');
    const { accessCode, role } = localAccessTokenRequestSchema.parse(input);
    const digest = (value: string) => createHash('sha256').update(value).digest();
    if (!timingSafeEqual(digest(accessCode), digest(this.config.LOCAL_TOKEN_ACCESS_CODE)))
      throw new AppError(401, 'INVALID_ACCESS_CODE', 'Invalid local access code');
    const token = await signLocalAccessToken(this.config, role);
    // Current database membership remains authoritative, including revocation.
    const identity = await this.authenticate(`Bearer ${token.accessToken}`, undefined);
    return { ...token, identity };
  }
  async authenticate(
    authorization: string | undefined,
    organizationHeader: string | undefined,
  ): Promise<Identity> {
    if (!authorization?.startsWith('Bearer '))
      throw new AppError(401, 'UNAUTHENTICATED', 'A bearer token is required');
    if (this.config.AUTH_MODE === 'google')
      return this.google.authenticate(authorization.slice(7), organizationHeader);
    let payload;
    try {
      ({ payload } = await jwtVerify(authorization.slice(7), this.key!, {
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
