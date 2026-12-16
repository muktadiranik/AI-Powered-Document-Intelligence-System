import { createRemoteJWKSet, jwtVerify, errors } from 'jose';
import type { JWTVerifyGetKey, JWTPayload } from 'jose';
import { z } from 'zod';
import { AppError } from '../errors.js';
import type { Config } from '../config.js';

export const GOOGLE_ISSUER = 'https://accounts.google.com';
export const GOOGLE_INVITATION_ISSUER = 'google-invitation';
export class GoogleTokenVerifier {
  private readonly keys: JWTVerifyGetKey;
  constructor(
    private readonly config: Config,
    keys?: JWTVerifyGetKey,
  ) {
    this.keys =
      keys ??
      createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), {
        timeoutDuration: 3000,
      });
  }
  async verify(
    credential: string,
  ): Promise<JWTPayload & { sub: string; email: string; iat: number; exp: number }> {
    if (this.config.AUTH_MODE !== 'google' || !this.config.GOOGLE_CLIENT_ID)
      throw new AppError(503, 'GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured');
    try {
      const { payload } = await jwtVerify(credential, this.keys, {
        issuer: [GOOGLE_ISSUER, 'accounts.google.com'],
        audience: this.config.GOOGLE_CLIENT_ID,
        algorithms: ['RS256'],
        requiredClaims: ['sub', 'iss', 'aud', 'iat', 'exp', 'email', 'email_verified'],
        maxTokenAge: this.config.AUTH_MAX_TOKEN_SECONDS,
        clockTolerance: 5,
      });
      if (
        payload.email_verified !== true ||
        !z.email().safeParse(payload.email).success ||
        typeof payload.sub !== 'string' ||
        !payload.sub ||
        payload.sub.length > 255 ||
        !payload.iat ||
        !payload.exp ||
        payload.exp - payload.iat > 3600 ||
        payload.aud !== this.config.GOOGLE_CLIENT_ID ||
        (payload.azp !== undefined && payload.azp !== this.config.GOOGLE_CLIENT_ID)
      )
        throw Error();
      return payload as JWTPayload & { sub: string; email: string; iat: number; exp: number };
    } catch (error) {
      if (
        error instanceof errors.JWKSTimeout ||
        (error instanceof TypeError && error.cause) ||
        (error instanceof errors.JOSEError && error.code === 'ERR_JOSE_GENERIC')
      )
        throw new AppError(
          503,
          'AUTH_UNAVAILABLE',
          'Google verification is temporarily unavailable',
        );
      throw new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired Google credential');
    }
  }
}
