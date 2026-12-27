import { PrismaClient } from "@prisma/client";
import { env } from "../config/env";
import { logger } from "../config/logger";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

/**
 * Returns a lazily initialized PrismaClient singleton.
 * Calling this only happens when a database operation is needed,
 * so the HTTP server and /api/health endpoint can run without a live DB.
 */
export function getPrismaClient(): PrismaClient {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }

  if (!globalForPrisma.prisma) {
    globalForPrisma.prisma = new PrismaClient({
      log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    });
  }

  return globalForPrisma.prisma;
}

export function hasInitializedDatabase(): boolean {
  return Boolean(globalForPrisma.prisma);
}

export async function disconnectDatabase(): Promise<void> {
  if (!globalForPrisma.prisma) {
    return;
  }

  try {
    await globalForPrisma.prisma.$disconnect();
    globalForPrisma.prisma = undefined;
    logger.info("Database client disconnected cleanly.");
  } catch (error) {
    logger.error({ err: error }, "Failed to disconnect database client.");
  }
}
