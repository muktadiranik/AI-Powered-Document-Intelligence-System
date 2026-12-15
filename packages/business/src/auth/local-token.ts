import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS } from '@docintel/contracts';
import type { Role } from '@docintel/contracts';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';

/** Used by the operator CLI and the access-code protected local issuer. */
export async function signLocalAccessToken(config: Config, role: Role) {
  if (
    config.AUTH_MODE !== 'local' ||
    config.NODE_ENV === 'production' ||
    config.LOCAL_AUTH_ENABLED !== 'true'
  )
    throw new AppError(404, 'LOCAL_TOKEN_UNAVAILABLE', 'Local token generation is unavailable');
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + config.AUTH_MAX_TOKEN_SECONDS;
  const accessToken = await new SignJWT({ organizationId: LOCAL_ORGANIZATION_ID })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('docintel-local')
    .setAudience(config.OIDC_AUDIENCE)
    .setSubject(LOCAL_USERS[role])
    .setJti(randomUUID())
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(new TextEncoder().encode(config.LOCAL_AUTH_SECRET));
  return {
    accessToken,
    tokenType: 'Bearer' as const,
    expiresIn: config.AUTH_MAX_TOKEN_SECONDS,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
  };
}
