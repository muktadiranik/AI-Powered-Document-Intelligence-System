import { inOrganization } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import { GOOGLE_ISSUER } from '../auth/google.js';

export class GoogleMembershipRepository {
  constructor(private readonly db: PrismaClient) {}
  async workspace(subject: string, registration?: { displayName: string; requestId: string }) {
    const rows = await this.db.$queryRaw<
      { id: string | null }[]
    >`SELECT google_account_workspace(${subject},${registration?.displayName ?? null},${registration?.requestId ?? null}::uuid)::text AS id`;
    return rows[0]?.id ?? null;
  }
  find(organizationId: string, subject: string) {
    return inOrganization(this.db, organizationId, (tx) =>
      tx.membership.findFirst({
        where: { organizationId, revokedAt: null, user: { issuer: GOOGLE_ISSUER, subject } },
        include: { user: { select: { id: true, displayName: true } } },
      }),
    );
  }
  claim(organizationId: string, email: string, subject: string, requestId: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string | null }[]
      >`SELECT claim_google_invitation(${organizationId}::uuid,${email},${subject})::text AS id`;
      const id = rows[0]?.id;
      if (!id) return null;
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorId: id,
          requestId,
          action: 'google_invitation_accepted',
          resourceId: id,
          metadata: { provider: 'google' },
        },
      });
      return tx.membership.findFirst({
        where: { organizationId, userId: id, revokedAt: null },
        include: { user: { select: { id: true, displayName: true } } },
      });
    });
  }
}
