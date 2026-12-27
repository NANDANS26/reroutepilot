import { env, validateProductionEnv } from "./config/env";
import { logger } from "./config/logger";
import {
  BackgroundJobWorker,
  PrismaJobRepository,
  ReminderService,
  type OutboundMessageProvider,
} from "./modules/jobs";
import { OptOutService, PrismaOptOutRepository } from "./modules/safety";
import { disconnectDatabase, getPrismaClient } from "./shared/db";

validateProductionEnv(env);

if (!env.DATABASE_URL) {
  logger.error("DATABASE_URL is required to run the standalone background worker.");
  process.exit(1);
}

const prisma = getPrismaClient();
const jobRepository = new PrismaJobRepository(prisma);
const optOutService = new OptOutService(new PrismaOptOutRepository(prisma));

// Web-chat reminder persistence provider (records reminder message in conversation; no live WABA dispatch)
const outboundProvider: OutboundMessageProvider = {
  sendMessage: async (request) => ({
    providerMessageRef: `web_reminder_${request.idempotencyKey}`,
    acceptedAt: new Date(),
  }),
};

const reminderService = new ReminderService(jobRepository, outboundProvider, optOutService);
const worker = new BackgroundJobWorker(jobRepository, reminderService, {
  pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
  concurrency: env.WORKER_CONCURRENCY,
  leaseDurationMs: env.JOB_LEASE_DURATION_MS,
});

worker.start();
logger.info(
  {
    pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    concurrency: env.WORKER_CONCURRENCY,
    leaseDurationMs: env.JOB_LEASE_DURATION_MS,
  },
  "Standalone ReRoutePilot background worker started"
);

let isShuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info({ signal }, "Worker graceful shutdown initiated");
  await worker.stop();
  await disconnectDatabase();
  logger.info("Worker graceful shutdown complete");
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
