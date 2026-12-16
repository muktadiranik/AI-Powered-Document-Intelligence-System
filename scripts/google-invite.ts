import 'dotenv/config';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  createDatabase,
  GOOGLE_ISSUER,
  GOOGLE_INVITATION_ISSUER,
  inOrganization,
} from '@docintel/business';
import { roleSchema, uuidSchema, LOCAL_ORGANIZATION_ID } from '@docintel/contracts';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    role: { type: 'string' },
    organization: { type: 'string' },
    subject: { type: 'string' },
    'user-id': { type: 'string' },
    revoke: { type: 'boolean', default: false },
  },
});
const organizationId = uuidSchema.parse(
  values.organization ?? process.env.GOOGLE_ORGANIZATION_ID ?? LOCAL_ORGANIZATION_ID,
);
const role = roleSchema.parse(values.role ?? 'viewer');
const subject = values.subject ? z.string().min(1).max(255).parse(values.subject) : undefined;
const userId = values['user-id'] ? uuidSchema.parse(values['user-id']) : undefined;
const email = values.email ? z.email().parse(values.email.toLowerCase()) : undefined;
if (!userId && !email)
  throw Error('Provide --email for an invitation or --user-id for an existing Google account');
if (!process.env.MIGRATION_DATABASE_URL)
  throw Error('Operator MIGRATION_DATABASE_URL is required; never expose it through the API');
const database = createDatabase(process.env.MIGRATION_DATABASE_URL);
try {
  await inOrganization(database.db, organizationId, async (tx) => {
    await tx.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const existing = userId ? await tx.user.findUniqueOrThrow({ where: { id: userId } }) : null;
    if (existing && ![GOOGLE_ISSUER, GOOGLE_INVITATION_ISSUER].includes(existing.issuer))
      throw Error('The existing user is not a Google identity or invitation');
    const issuer = subject ? GOOGLE_ISSUER : GOOGLE_INVITATION_ISSUER;
    const user =
      existing ??
      (values.revoke
        ? await tx.user.findUnique({
            where: { issuer_subject: { issuer, subject: subject ?? email! } },
          })
        : await tx.user.upsert({
            where: { issuer_subject: { issuer, subject: subject ?? email! } },
            create: { issuer, subject: subject ?? email!, displayName: email! },
            update: {},
          }));
    if (!user)
      throw Error('No pending invitation found; after acceptance use --user-id or --subject');
    if (values.revoke) {
      await tx.membership.update({
        where: { organizationId_userId: { organizationId, userId: user.id } },
        data: { revokedAt: new Date() },
      });
    } else {
      await tx.membership.upsert({
        where: { organizationId_userId: { organizationId, userId: user.id } },
        create: { organizationId, userId: user.id, role },
        update: { role, revokedAt: null },
      });
    }
    await tx.auditEvent.create({
      data: {
        organizationId,
        requestId: randomUUID(),
        action: values.revoke ? 'google_membership_revoked' : 'google_membership_invited',
        resourceId: user.id,
        metadata: { source: 'operator', role },
      },
    });
    console.log(
      JSON.stringify({
        userId: user.id,
        organizationId,
        role: values.revoke ? null : role,
        status: values.revoke ? 'revoked' : 'invited',
        emailSent: false,
      }),
    );
  });
} finally {
  await database.close();
}
