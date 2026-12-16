import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { JWTVerifyGetKey } from 'jose';
import type { Redis } from 'ioredis';
import {
  googleChallengeRequestSchema,
  googleSignInRequestSchema,
  uuidSchema,
} from '@docintel/contracts';
import type { Config } from '../config.js';
import type { PrismaClient } from '../adapters/database.js';
import { AppError } from '../errors.js';
import { GoogleTokenVerifier } from '../auth/google.js';
import { GoogleMembershipRepository } from '../repositories/google-memberships.js';
import { BrowserSessionService } from '../auth/browser-session.js';

type Membership = NonNullable<Awaited<ReturnType<GoogleMembershipRepository['find']>>>;
const identity = (member: Membership) => ({
  userId: member.user.id,
  organizationId: member.organizationId,
  role: member.role,
  displayName: member.user.displayName,
});
const digest = (value: string) => createHash('sha256').update(value).digest();
export interface GoogleAuthenticationOptions {
  redis?: Pick<Redis, 'status' | 'connect' | 'set' | 'getdel' | 'get' | 'expire' | 'del'>;
  googleKeys?: JWTVerifyGetKey;
  memberships?: GoogleMembershipRepository;
}
export class GoogleAuthenticationService {
  readonly sessions: BrowserSessionService;
  private readonly verifier: GoogleTokenVerifier;
  private readonly members: GoogleMembershipRepository;
  constructor(
    private readonly config: Config,
    db: PrismaClient,
    private readonly options: GoogleAuthenticationOptions = {},
  ) {
    this.verifier = new GoogleTokenVerifier(config, options.googleKeys);
    this.members = options.memberships ?? new GoogleMembershipRepository(db);
    this.sessions = new BrowserSessionService(config, this.members, options);
  }
  configuration() {
    return {
      mode: this.config.AUTH_MODE,
      enabled: this.config.AUTH_MODE === 'google' && !!this.config.GOOGLE_CLIENT_ID,
      googleClientId:
        this.config.AUTH_MODE === 'google' ? this.config.GOOGLE_CLIENT_ID || null : null,
      defaultOrganizationId: this.config.GOOGLE_ORGANIZATION_ID,
    };
  }
  private async redis() {
    if (!this.configuration().enabled)
      throw new AppError(
        503,
        'GOOGLE_NOT_CONFIGURED',
        'Configure GOOGLE_CLIENT_ID to enable Google sign-in',
      );
    const redis = this.options.redis;
    if (!redis)
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Google sign-in is temporarily unavailable');
    try {
      if (redis.status === 'wait' || redis.status === 'end') await redis.connect();
      if (redis.status !== 'ready') throw Error();
      return redis;
    } catch {
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Google sign-in is temporarily unavailable');
    }
  }
  async challenge(input: unknown) {
    const body = googleChallengeRequestSchema.parse(input);
    const redis = await this.redis();
    const challengeId = randomUUID(),
      nonce = randomBytes(32).toString('base64url');
    try {
      await redis.set(
        `auth:google:${challengeId}`,
        JSON.stringify({
          nonceHash: digest(nonce).toString('hex'),
          organizationId: body.organizationId ?? null,
        }),
        'EX',
        300,
        'NX',
      );
    } catch {
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Google sign-in is temporarily unavailable');
    }
    return { challengeId, nonce, expiresIn: 300 as const };
  }
  async signIn(input: unknown, requestId: string) {
    const body = googleSignInRequestSchema.parse(input),
      redis = await this.redis();
    let saved: string | null;
    try {
      saved = await redis.getdel(`auth:google:${body.challengeId}`);
    } catch {
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Google sign-in is temporarily unavailable');
    }
    if (!saved)
      throw new AppError(
        401,
        'LOGIN_CHALLENGE_EXPIRED',
        'Restart Google sign-in; the challenge expired or was already used',
      );
    const challenge = z
      .object({
        nonceHash: z.string().regex(/^[a-f0-9]{64}$/),
        organizationId: uuidSchema.nullable(),
      })
      .parse(JSON.parse(saved));
    const claims = await this.verifier.verify(body.credential);
    if (
      typeof claims.nonce !== 'string' ||
      !timingSafeEqual(digest(claims.nonce), Buffer.from(challenge.nonceHash, 'hex'))
    )
      throw new AppError(
        401,
        'INVALID_LOGIN_CHALLENGE',
        'Google sign-in did not match this browser login attempt',
      );
    const preferredOrganization = challenge.organizationId ?? this.config.GOOGLE_ORGANIZATION_ID;
    let member = await this.members.find(preferredOrganization, claims.sub);
    if (!member) {
      // Email-based first binding is restricted to addresses for which Google is
      // authoritative. Other Google accounts need explicit subject provisioning.
      const authoritative =
        claims.email.toLowerCase().endsWith('@gmail.com') ||
        (typeof claims.hd === 'string' && claims.hd.length > 0);
      if (authoritative)
        member = await this.members.claim(
          preferredOrganization,
          claims.email.toLowerCase(),
          claims.sub,
          requestId,
        );
      member ??= await this.members.find(preferredOrganization, claims.sub);
    }
    if (!member && !challenge.organizationId) {
      // Register by verified Google subject, never by email or browser role.
      // Existing memberships are retained; new accounts get a private workspace.
      const organizationId = await this.members.workspace(claims.sub, {
        displayName:
          typeof claims.name === 'string' && claims.name.trim()
            ? claims.name.trim().slice(0, 200)
            : 'Google user',
        requestId,
      });
      if (organizationId) member = await this.members.find(organizationId, claims.sub);
    }
    if (!member)
      throw new AppError(
        403,
        'FORBIDDEN',
        'This Google account has no active access to the selected workspace.',
      );
    return {
      subject: claims.sub,
      identity: identity(member),
      expiresAt: new Date(
        Math.min(claims.exp, claims.iat + this.config.AUTH_MAX_TOKEN_SECONDS) * 1000,
      ).toISOString(),
    };
  }
  async authenticate(credential: string, organizationHeader?: string) {
    const claims = await this.verifier.verify(credential);
    const organizationId = organizationHeader
      ? uuidSchema.parse(organizationHeader)
      : await this.members.workspace(claims.sub);
    if (!organizationId)
      throw new AppError(403, 'FORBIDDEN', 'Active organization membership is required');
    const member = await this.members.find(organizationId, claims.sub);
    if (!member) throw new AppError(403, 'FORBIDDEN', 'Active organization membership is required');
    return identity(member);
  }
}
