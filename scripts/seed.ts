import 'dotenv/config';
import { createDatabase } from '@docintel/business';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS } from '@docintel/contracts';

if (process.env['NODE_ENV'] === 'production')
  throw new Error('Local seed is disabled in production');
const url = process.env['MIGRATION_DATABASE_URL'];
if (!url) throw new Error('MIGRATION_DATABASE_URL is required for local seed');
const { db, close } = createDatabase(url);
try {
  await db.organization.upsert({
    where: { id: LOCAL_ORGANIZATION_ID },
    create: { id: LOCAL_ORGANIZATION_ID, name: 'Local organization' },
    update: {},
  });
  for (const [role, id] of process.env['AUTH_MODE'] === 'google'
    ? []
    : Object.entries(LOCAL_USERS)) {
    const assignedRole = role as keyof typeof LOCAL_USERS;
    await db.user.upsert({
      where: { id },
      create: { id, issuer: 'docintel-local', subject: id, displayName: `Local ${role}` },
      update: {},
    });
    await db.membership.upsert({
      where: { organizationId_userId: { organizationId: LOCAL_ORGANIZATION_ID, userId: id } },
      create: { organizationId: LOCAL_ORGANIZATION_ID, userId: id, role: assignedRole },
      update: {},
    });
  }
  console.log(
    process.env['AUTH_MODE'] === 'google'
      ? 'Organization ready. Invite Google accounts explicitly; no users or roles were auto-enrolled.'
      : 'Local viewer, reviewer and admin memberships are ready. No document data was fabricated.',
  );
} finally {
  await close();
}
