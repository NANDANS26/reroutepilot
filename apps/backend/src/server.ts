import type { Server } from "node:http";
import { createApp } from "./app";
import { env, validateProductionEnv } from "./config/env";
import { logger } from "./config/logger";
import { AgentOrchestrator, GeminiLlmProvider } from "./modules/agent";
import { DemoChatSessionService, DemoDeterministicLlmProvider } from "./modules/chat";
import {
  type EvalConversationRoutesDeps,
  type EvalRepository,
  InMemoryEvalRepository,
  PrismaEvalRepository,
} from "./modules/eval";
import { NdrSyncService, normalizeTmsNdrRecord, PrismaNdrSyncRepository } from "./modules/ndr";
import {
  BackgroundJobWorker,
  PrismaJobRepository,
  ReminderService,
  type OutboundMessageProvider,
} from "./modules/jobs";
import { OpsService, PrismaOpsRepository } from "./modules/ops";
import {
  DecisionShadowService,
  HistoricalOutcomeImporter,
  InMemoryDecisionLogSink,
  InMemoryOutcomePersistenceAdapter,
  OperatorIntelligenceService,
  PrismaDecisionLogSink,
  PrismaOutcomePersistenceAdapter,
  RecoveryOutcomeService,
  SchedulingService,
  TmsOutcomeCollectorService,
} from "./modules/intelligence";
import { MlClient } from "./modules/ml";
import {
  PrismaTmsOperationStore,
  TmsClient,
  TmsIdempotencyService,
  TmsReconciliationService,
} from "./modules/tms";
import { OptOutService, PolicyService, PrismaOptOutRepository } from "./modules/safety";
import { HumanTakeoverService, PrismaHumanTakeoverRepository } from "./modules/takeover";
import { NdrRescueWorkflowEngine, PrismaWorkflowRepository } from "./modules/workflow";
import { disconnectDatabase, getPrismaClient } from "./shared/db";

validateProductionEnv(env);

const effectiveChatSecret =
  env.CHAT_TOKEN_SECRET ??
  (env.NODE_ENV !== "production" ? "dev-local-demo-chat-token-secret" : undefined);

const effectiveOpsSecret =
  env.OPS_AUTH_SECRET ??
  (env.NODE_ENV !== "production" ? "dev-local-ops-session-token-secret" : undefined);

const effectiveOpsAccessCode =
  env.OPS_ACCESS_CODE ??
  (env.NODE_ENV !== "production" ? "12341234" : undefined);

const mlClient = new MlClient({
  baseUrl: env.ML_SERVICE_URL,
  timeoutMs: env.ML_SERVICE_TIMEOUT_MS,
});

const demoService =
  env.DEMO_MODE_ENABLED && effectiveChatSecret
    ? new DemoChatSessionService(effectiveChatSecret, {
        geminiApiKey: env.GEMINI_API_KEY,
        geminiModel: env.GEMINI_MODEL,
        mlClient,
        prisma: env.DATABASE_URL ? getPrismaClient() : undefined,
        mode: "demo",
      })
    : undefined;

// Production-safe public sandbox: always uses isolated in-memory storage and dry-run TMS (never touches Prisma or live TMS).
const sandboxService =
  env.PUBLIC_SANDBOX_ENABLED && effectiveChatSecret
    ? new DemoChatSessionService(effectiveChatSecret, {
        geminiApiKey: env.GEMINI_API_KEY,
        geminiModel: env.GEMINI_MODEL,
        mlClient,
        mode: "sandbox",
      })
    : undefined;

let opsService: OpsService | undefined;
let evalRepository: EvalRepository = new InMemoryEvalRepository();
let evalConversation: EvalConversationRoutesDeps | undefined;
let readinessCheck: (() => Promise<boolean>) | undefined;
let takeoverService: HumanTakeoverService | undefined;
let jobRepository: PrismaJobRepository | undefined;
let worker: BackgroundJobWorker | undefined;
let outcomeAdapter: PrismaOutcomePersistenceAdapter | undefined;
let outcomeService = new RecoveryOutcomeService(new InMemoryOutcomePersistenceAdapter(), mlClient);
let shadowService = new DecisionShadowService(new InMemoryDecisionLogSink(), mlClient);
let collectorService: TmsOutcomeCollectorService | undefined;
let historicalImporter: HistoricalOutcomeImporter | undefined;
let ndrSyncService: NdrSyncService | undefined;
let ndrPhoneHashSecret: string | undefined;

const tmsClient = env.TMS_BASE_URL
  ? new TmsClient({
      baseUrl: env.TMS_BASE_URL,
      timeoutMs: env.TMS_TIMEOUT_MS,
      rateLimitPerMinute: env.TMS_RATE_LIMIT_PER_MIN,
      maxRetries: env.TMS_MAX_RETRIES,
    })
  : undefined;

if (env.DATABASE_URL) {
  const prisma = getPrismaClient();
  outcomeAdapter = new PrismaOutcomePersistenceAdapter(prisma);
  const decisionSink = new PrismaDecisionLogSink(prisma);
  outcomeService = new RecoveryOutcomeService(outcomeAdapter, mlClient);
  shadowService = new DecisionShadowService(decisionSink, mlClient);
  historicalImporter = new HistoricalOutcomeImporter(outcomeService, shadowService);
  if (tmsClient) {
    collectorService = new TmsOutcomeCollectorService(tmsClient, outcomeService, shadowService);
  }
  takeoverService = new HumanTakeoverService(new PrismaHumanTakeoverRepository(prisma));
  jobRepository = new PrismaJobRepository(prisma);
  opsService = new OpsService(new PrismaOpsRepository(prisma), takeoverService, mlClient);
  evalRepository = new PrismaEvalRepository(prisma);
  readinessCheck = async () => {
    await prisma.$queryRawUnsafe("SELECT 1");
    return true;
  };

  if (tmsClient) {
    const evalLlmProvider = env.GEMINI_API_KEY
      ? new GeminiLlmProvider({
          apiKey: env.GEMINI_API_KEY,
          modelName: env.GEMINI_MODEL,
          timeoutMs: env.GEMINI_TIMEOUT_MS,
          maxAttempts: env.GEMINI_MAX_RETRIES,
        })
      : new DemoDeterministicLlmProvider();
    const evalOrchestrator = new AgentOrchestrator(evalLlmProvider, {
      confidenceThreshold: env.AI_CONFIDENCE_THRESHOLD,
      mlClient,
    });
    const evalOpStore = new PrismaTmsOperationStore(prisma);
    const evalOptOutService = new OptOutService(new PrismaOptOutRepository(prisma));
    const evalWorkflowEngine = new NdrRescueWorkflowEngine(
      new PrismaWorkflowRepository(prisma),
      evalOrchestrator,
      tmsClient,
      new TmsIdempotencyService(evalOpStore),
      new TmsReconciliationService(tmsClient, evalOpStore),
      {
        policyService: new PolicyService(),
        optOutService: evalOptOutService,
        takeoverService,
        shadowService,
        reminderDelayMinutes: env.REMINDER_DELAY_MINUTES,
      }
    );
    const ndrSyncRepo = new PrismaNdrSyncRepository(prisma);
    const phoneHashSecret =
      env.PHONE_HASH_SECRET ??
      (env.NODE_ENV !== "production" ? "dev-local-phone-hash-secret" : undefined);
    ndrSyncService = new NdrSyncService(tmsClient, ndrSyncRepo);
    ndrPhoneHashSecret = phoneHashSecret;

    evalConversation = {
      enabled: env.EVAL_ENDPOINTS_ENABLED,
      workflowEngine: evalWorkflowEngine,
      fallbackTmsCredentials: env.TMS_API_KEY
        ? { tenantKeyId: "default", apiKey: env.TMS_API_KEY }
        : undefined,
      resolveOrSyncNdrByAwb: async ({ awb, tmsApiKey, tenantKeyId }) => {
        const existing = await prisma.shipment.findUnique({
          where: { tenantKeyId_awb: { tenantKeyId, awb } },
          include: {
            ndrEvents: { orderBy: { createdAt: "desc" }, take: 1 },
            customer: { select: { preferredLanguage: true } },
          },
        });
        if (existing && existing.ndrEvents.length > 0) {
          return {
            brandId: existing.brandId,
            shipmentId: existing.id,
            ndrEventId: existing.ndrEvents[0].id,
            tenantKeyId: existing.tenantKeyId,
            preferredLanguage: existing.customer?.preferredLanguage ?? null,
          };
        }

        if (!phoneHashSecret) {
          throw new Error("PHONE_HASH_SECRET is required to sync NDR records.");
        }

        const page = await tmsClient.listAllNdrs(
          { tenantKeyId, apiKey: tmsApiKey },
          { awb }
        );
        const rawRecord =
          page.items.find((item) => item.awb === awb) ?? page.items[0];
        if (!rawRecord) {
          return null;
        }

        const normalized = normalizeTmsNdrRecord(rawRecord, { phoneHashSecret });
        const brandCode =
          (normalized.incomingBrand ?? "DEFAULT")
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9_-]+/g, "_") || "DEFAULT";
        const brand = await prisma.brand.upsert({
          where: { code: brandCode },
          update: {},
          create: { code: brandCode, name: brandCode },
          select: { id: true },
        });

        await ndrSyncRepo.persistNormalizedNdr({
          tenantKeyId,
          brandId: brand.id,
          record: normalized,
        });

        const synced = await prisma.shipment.findUnique({
          where: { tenantKeyId_awb: { tenantKeyId, awb } },
          include: {
            ndrEvents: { orderBy: { createdAt: "desc" }, take: 1 },
            customer: { select: { preferredLanguage: true } },
          },
        });
        if (!synced || synced.ndrEvents.length === 0) {
          return null;
        }

        return {
          brandId: synced.brandId,
          shipmentId: synced.id,
          ndrEventId: synced.ndrEvents[0].id,
          tenantKeyId: synced.tenantKeyId,
          preferredLanguage: synced.customer?.preferredLanguage ?? null,
        };
      },
    };
  }

  if (env.WORKER_ENABLED) {
    const optOutService = new OptOutService(new PrismaOptOutRepository(prisma));
    // Web-chat reminder persistence provider (records reminder message in conversation; no live WABA dispatch)
    const outboundProvider: OutboundMessageProvider = {
      sendMessage: async (request) => ({
        providerMessageRef: `web_reminder_${request.idempotencyKey}`,
        acceptedAt: new Date(),
      }),
    };
    const reminderService = new ReminderService(jobRepository, outboundProvider, optOutService);
    const activeOutcomeAdapter = outcomeAdapter;
    const activeCollector = collectorService;
    worker = new BackgroundJobWorker(jobRepository, reminderService, {
      pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
      concurrency: env.WORKER_CONCURRENCY,
      leaseDurationMs: env.JOB_LEASE_DURATION_MS,
      outcomeSync:
        env.OUTCOME_SYNC_ENABLED && activeCollector && env.TMS_API_KEY
          ? {
              intervalMs: env.OUTCOME_SYNC_INTERVAL_MS,
              runSync: async () => {
                await activeCollector.collectFromTms(
                  { tenantKeyId: "default", apiKey: env.TMS_API_KEY! },
                  {
                    maxShipmentsPerCycle: env.OUTCOME_SYNC_MAX_SHIPMENTS_PER_CYCLE,
                    resolveShipmentByAwb: (awb) => activeOutcomeAdapter.findShipmentByAwbAndBrand(awb).then((r) => (r ? { brandId: r.brandId, shipmentId: r.id, ndrEventId: r.latestNdrEventId } : null)),
                  }
                );
              },
            }
          : undefined,
    });
  }
}

const app = createApp({
  readinessCheck,
  evalConversation,
  customerChat: {
    demoService,
    sandboxService,
    mlClient,
    chatTokenSecret: effectiveChatSecret,
    demoModeEnabled: env.DEMO_MODE_ENABLED && Boolean(effectiveChatSecret),
    publicSandboxEnabled: env.PUBLIC_SANDBOX_ENABLED && Boolean(effectiveChatSecret),
    sandboxRateLimitPerMinute: env.PUBLIC_SANDBOX_RATE_LIMIT_PER_MIN,
  },
  ops: {
    opsService,
    evalDeps: {
      repository: evalRepository,
      datasetPath: env.EVAL_DATASET_PATH,
      geminiApiKey: env.GEMINI_API_KEY,
      geminiModel: env.GEMINI_MODEL,
    },
    opsAuthSecret: effectiveOpsSecret,
    opsAccessCode: effectiveOpsAccessCode,
    opsSessionTtlSeconds: env.OPS_SESSION_TTL_SECONDS,
    nodeEnv: env.NODE_ENV,
    ndrSync: ndrSyncService
      ? {
          getStatus: () =>
            ndrSyncService!.getSyncStatus(
              Boolean(tmsClient && env.TMS_API_KEY && ndrPhoneHashSecret)
            ),
          sync: async (opts) => {
            if (!env.TMS_API_KEY || !ndrPhoneHashSecret) {
              return { syncStatus: ndrSyncService!.getSyncStatus(false), nextPage: null };
            }
            const startPage = opts.startPage ?? 1;
            const maxPages = Math.min(opts.maxPages ?? 4, 10);
            const perPage = Math.min(opts.perPage ?? 50, 50);
            const result = await ndrSyncService!.syncAllBrandsFromTms({
              tenantKeyId: "default",
              credentials: { tenantKeyId: "default", apiKey: env.TMS_API_KEY! },
              phoneHashSecret: ndrPhoneHashSecret!,
              statusFilter: opts.statusFilter ?? "open",
              startPage,
              maxPages,
              perPage,
              correlationId: opts.correlationId,
            });
            const nextPage = result.paginationCompleted
              ? null
              : startPage + result.pagesFetched;
            return {
              syncStatus: ndrSyncService!.getSyncStatus(true),
              result,
              nextPage,
            };
          },
        }
      : undefined,
    intelligence: {
      schedulingService: new SchedulingService(mlClient),
      operatorIntelligenceService: new OperatorIntelligenceService(
        env.DATABASE_URL ? getPrismaClient() : null,
        mlClient,
        collectorService
      ),
      collectorService,
      historicalImporter,
      runManualOutcomeSync:
        collectorService && outcomeAdapter && env.TMS_API_KEY
          ? async (brandIds) => {
              const targets = await outcomeAdapter!.listSyncTargets({
                brandIds,
                limit: env.OUTCOME_SYNC_MAX_SHIPMENTS_PER_CYCLE,
              });
              return collectorService!.syncShipmentOutcomes(
                { tenantKeyId: "ops-manual", apiKey: env.TMS_API_KEY! },
                targets
              );
            }
          : undefined,
      resolveShipmentByAwbAndBrand: outcomeAdapter
        ? async (awb, brandCode) => {
            const prisma = getPrismaClient();
            const brand = await prisma.brand.findUnique({ where: { code: brandCode } });
            if (!brand) return null;
            return outcomeAdapter!.findShipmentByAwbAndBrand(awb, brand.id);
          }
        : undefined,
      mlClient,
    },
  },
  carrierWebhook:
    outcomeAdapter && env.CARRIER_WEBHOOK_SECRET
      ? {
          webhookSecret: env.CARRIER_WEBHOOK_SECRET,
          authorizedSource: env.CARRIER_WEBHOOK_SOURCE,
          maxSkewSeconds: env.CARRIER_WEBHOOK_MAX_SKEW_SECONDS,
          outcomeService,
          shadowService,
          resolveShipmentByAwbAndBrand: async (awb, brandCode) => {
            const prisma = getPrismaClient();
            const brand = await prisma.brand.findUnique({ where: { code: brandCode } });
            if (!brand) return null;
            return outcomeAdapter!.findShipmentByAwbAndBrand(awb, brand.id);
          },
        }
      : undefined,
  internalOperations:
    takeoverService && jobRepository && env.INTERNAL_API_TOKEN
      ? {
          takeoverService,
          jobRepository,
          internalApiToken: env.INTERNAL_API_TOKEN,
        }
      : undefined,
});

const server: Server = app.listen(env.PORT, () => {
  logger.info(
    {
      port: env.PORT,
      frontendUrl: env.FRONTEND_URL,
      workerEnabled: Boolean(worker),
    },
    "Backend server listening"
  );
  worker?.start();
  if (env.DATABASE_URL && ndrSyncService && env.TMS_API_KEY && ndrPhoneHashSecret) {
    void (async () => {
      try {
        const existingNdrs = await getPrismaClient().ndrEvent.count();
        if (existingNdrs === 0 && !ndrSyncService!.isSyncRunning()) {
          logger.info("No NDR events in database; starting initial bounded TMS NDR sync");
          await ndrSyncService!.syncAllBrandsFromTms({
            tenantKeyId: "default",
            credentials: { tenantKeyId: "default", apiKey: env.TMS_API_KEY! },
            phoneHashSecret: ndrPhoneHashSecret!,
            statusFilter: "open",
            startPage: 1,
            maxPages: 4,
            perPage: 50,
            correlationId: "startup-initial-sync",
          });
        }
      } catch (err) {
        logger.warn({ err }, "Initial startup TMS NDR sync failed");
      }
    })();
  }
});

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  logger.info({ signal }, "Graceful shutdown initiated");

  const forceExitTimer = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref();

  server.close(async (closeError) => {
    if (closeError) {
      logger.error({ err: closeError }, "Error while closing HTTP server");
    }

    if (worker) {
      await worker.stop();
    }
    await disconnectDatabase();
    clearTimeout(forceExitTimer);
    logger.info("Graceful shutdown complete");
    process.exit(closeError ? 1 : 0);
  });
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
