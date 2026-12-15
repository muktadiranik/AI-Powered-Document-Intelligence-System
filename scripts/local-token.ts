import { SignJWT } from 'jose';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS, roleSchema } from '@docintel/contracts';
import { loadConfig } from '@docintel/business';

const config = loadConfig();
if (config.AUTH_MODE !== 'local' || config.NODE_ENV === 'production')
  throw new Error('Token minting requires explicit local authentication mode');
const role = roleSchema.parse(process.argv[2] ?? 'reviewer');
const issuedAt = Math.floor(Date.now() / 1000);
const token = await new SignJWT({ organizationId: LOCAL_ORGANIZATION_ID })
  .setProtectedHeader({ alg: 'HS256' })
  .setIssuer('docintel-local')
  .setAudience(config.OIDC_AUDIENCE)
  .setSubject(LOCAL_USERS[role])
  .setIssuedAt(issuedAt)
  .setExpirationTime(issuedAt + config.AUTH_MAX_TOKEN_SECONDS)
  .sign(new TextEncoder().encode(config.LOCAL_AUTH_SECRET));
console.log(token);
