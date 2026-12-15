import type { Transaction } from '../adapters/database.js';

export class DocumentRepository {
  list(tx: Transaction, organizationId: string, limit: number) {
    return tx.document.findMany({
      where: { organizationId, deletedAt: null },
      take: limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true, status: true, createdAt: true },
    });
  }
}
