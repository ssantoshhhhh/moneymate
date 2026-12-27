import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export type DatabaseClient = PrismaClient;

export interface DatabaseOptions {
  url: string;
  poolMax: number;
}

/**
 * Creates the Prisma client using the node-postgres driver adapter (Prisma 7).
 * One client per process; it is created in the composition root (server.ts)
 * and injected into services - never imported as a global singleton.
 */
export function createDatabaseClient(options: DatabaseOptions): DatabaseClient {
  const adapter = new PrismaPg({
    connectionString: options.url,
    max: options.poolMax,
  });
  return new PrismaClient({ adapter });
}

/** Lightweight liveness probe for the readiness endpoint. */
export async function pingDatabase(db: DatabaseClient): Promise<void> {
  await db.$queryRaw`SELECT 1`;
}
