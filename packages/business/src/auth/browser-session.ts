import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { uuidSchema } from '@docintel/contracts';
import type { Identity } from '@docintel/contracts';
import type { Config } from '../config.js';
import type { GoogleAuthenticationOptions } from '../services/google-authentication.js';
import type { GoogleMembershipRepository } from '../repositories/google-memberships.js';
import { AppError } from '../errors.js';

const storedSchema = z
  .object({
    subject: z.string().min(1),
    organizationId: uuidSchema,
    clientId: z.string().min(1),
    csrfToken: z.string().min(32),
  })
  .strict();
const hash = (value: string) => createHash('sha256').update(value).digest();
export class BrowserSessionService {
  constructor(
    private readonly config: Config,
    private readonly members: GoogleMembershipRepository,
    private readonly options: GoogleAuthenticationOptions,
  ) {}
  get cookieName() {
    return this.config.NODE_ENV === 'production' ? '__Host-docintel_session' : 'docintel_session';
  }
  get cookieOptions() {
    return {
      httpOnly: true,
      secure: this.config.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/',
    };
  }
  get enabled() {
    return this.config.AUTH_MODE === 'google' && !!this.config.GOOGLE_CLIENT_ID;
  }
  private key(id: string) {
    return `auth:browser:${hash(id).toString('hex')}`;
  }
  private cookieId(cookie: string | undefined) {
    const values = (cookie ?? '')
      .split(';')
      .map((v) => v.trim())
      .filter((v) => v.startsWith(`${this.cookieName}=`));
    if (values.length !== 1) return null;
    const id = values[0]!.slice(this.cookieName.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(id) ? id : null;
  }
  hasCookie(cookie: string | undefined) {
    return this.enabled && !!this.cookieId(cookie);
  }
  private async redis() {
    const redis = this.options.redis;
    if (!redis) throw new AppError(503, 'AUTH_UNAVAILABLE', 'Session storage is unavailable');
    try {
      if (redis.status === 'wait' || redis.status === 'end') await redis.connect();
      if (redis.status !== 'ready') throw Error();
      return redis;
    } catch {
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Session storage is unavailable');
    }
  }
  private async command<T>(work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Session storage is unavailable');
    }
  }
  private descriptor(identity: Identity, csrfToken: string) {
    return {
      identity,
      csrfToken,
      expiresAt: new Date(Date.now() + this.config.AUTH_SESSION_TTL_SECONDS * 1000).toISOString(),
    };
  }
  private csrf(
    record: z.infer<typeof storedSchema>,
    origin: string | undefined,
    csrfToken: string | undefined,
  ) {
    if (
      !origin ||
      !this.config.corsOrigins.includes(origin) ||
      !csrfToken ||
      !timingSafeEqual(hash(csrfToken), hash(record.csrfToken))
    )
      throw new AppError(
        403,
        'CSRF_FORBIDDEN',
        'This session requires an allowed origin and CSRF token',
      );
  }
  async create(subject: string, identity: Identity, oldCookie?: string) {
    if (!this.enabled)
      throw new AppError(503, 'AUTH_UNAVAILABLE', 'Browser sessions are unavailable');
    const redis = await this.redis(),
      id = randomBytes(32).toString('base64url'),
      csrfToken = randomBytes(32).toString('base64url');
    await this.command(() =>
      redis.set(
        this.key(id),
        JSON.stringify({
          subject,
          organizationId: identity.organizationId,
          clientId: this.config.GOOGLE_CLIENT_ID,
          csrfToken,
        }),
        'EX',
        this.config.AUTH_SESSION_TTL_SECONDS,
        'NX',
      ),
    );
    const previous = this.cookieId(oldCookie);
    if (previous) await this.command(() => redis.del(this.key(previous)));
    return { id, ...this.descriptor(identity, csrfToken) };
  }
  async read(
    cookie: string | undefined,
    organization?: string,
    write?: { origin: string | undefined; csrfToken: string | undefined },
  ) {
    const id = this.cookieId(cookie);
    if (!this.enabled || !id) return null;
    const redis = await this.redis(),
      raw = await this.command(() => redis.get(this.key(id)));
    if (!raw) return null;
    const record = storedSchema.parse(JSON.parse(raw));
    if (record.clientId !== this.config.GOOGLE_CLIENT_ID) return null;
    if (write) this.csrf(record, write.origin, write.csrfToken);
    const member = await this.members.find(
      uuidSchema.parse(organization ?? record.organizationId),
      record.subject,
    );
    if (!member) throw new AppError(403, 'FORBIDDEN', 'Active organization membership is required');
    // EXPIRE never recreates a session deleted by a concurrent logout.
    if (
      !(await this.command(() => redis.expire(this.key(id), this.config.AUTH_SESSION_TTL_SECONDS)))
    )
      return null;
    return {
      id,
      ...this.descriptor(
        {
          userId: member.user.id,
          organizationId: member.organizationId,
          role: member.role,
          displayName: member.user.displayName,
        },
        record.csrfToken,
      ),
    };
  }
  async revoke(
    cookie: string | undefined,
    origin: string | undefined,
    csrfToken: string | undefined,
  ) {
    if (!origin || !this.config.corsOrigins.includes(origin))
      throw new AppError(403, 'CSRF_FORBIDDEN', 'Sign-out requires an allowed origin');
    const id = this.cookieId(cookie);
    if (!id) return;
    const redis = await this.redis(),
      raw = await this.command(() => redis.get(this.key(id)));
    if (!raw) return;
    this.csrf(storedSchema.parse(JSON.parse(raw)), origin, csrfToken);
    await this.command(() => redis.del(this.key(id)));
  }
}
