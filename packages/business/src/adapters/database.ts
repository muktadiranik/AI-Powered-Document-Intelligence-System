import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../../generated/prisma/client.js';
import { uuidSchema } from '@docintel/contracts';

export { Prisma, PrismaClient };
export type Transaction = Prisma.TransactionClient;
export function createDatabase(connectionString: string) {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString,
      max: 5,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 10000,
      statement_timeout: 3000,
    }),
  });
  return {
    db,
    close: async () => {
      await db.$disconnect();
    },
  };
}
export function inOrganization<T>(
  db: PrismaClient,
  organizationId: string,
  work: (tx: Transaction) => Promise<T>,
  timeout = 5000,
): Promise<T> {
  uuidSchema.parse(organizationId);
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true)`;
      return work(tx);
    },
    { timeout },
  );
}
