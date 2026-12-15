import { SignJWT } from 'jose';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS } from '@docintel/contracts';
import type { Role } from '@docintel/contracts';
import type { Config } from '@docintel/business';

export function testToken(config: Config, role: Role) {
  if (config.AUTH_MODE !== 'local' || config.NODE_ENV === 'production')
    throw new Error('Integration helpers require local mode');
  return new SignJWT({ organizationId: LOCAL_ORGANIZATION_ID })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('docintel-local')
    .setAudience(config.OIDC_AUDIENCE)
    .setSubject(LOCAL_USERS[role])
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(config.LOCAL_AUTH_SECRET));
}
export async function waitFor<T>(
  operation: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 45000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await operation();
      if (predicate(value)) return value;
    } catch {
      /* A restart may temporarily refuse connections. */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('Acceptance condition was not met within the timeout');
}
