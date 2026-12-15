import type { PrismaClient } from '../adapters/database.js';
import { inOrganization } from '../adapters/database.js';
import { DocumentRepository } from '../repositories/documents.js';

export class DocumentService {
  constructor(
    private readonly db: PrismaClient,
    private readonly repository = new DocumentRepository(),
  ) {}
  list(organizationId: string, limit: number) {
    return inOrganization(this.db, organizationId, (tx) =>
      this.repository.list(tx, organizationId, limit),
    );
  }
}
