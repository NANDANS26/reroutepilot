import {
  ConversationStatus,
  HumanTakeoverStatus,
  JobStatus,
  JobType,
  LanguageCode,
  NdrProcessingStatus,
  NdrReasonCode,
  OptOutStatus,
  ShipmentStatus,
} from "@prisma/client";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import {
  BackgroundJobWorker,
  type ClaimedJobResult,
  type JobRecord,
  type JobRepository,
  OutboundProviderError,
  type OutboundMessageProvider,
  type OutboundSendRequest,
  type ReminderSendContext,
  ReminderService,
  type ScheduleJobInput,
  buildReminderDedupeKey,
} from "../src/modules/jobs";
import { normalizeTmsNdrRecord } from "../src/modules/ndr/ndr.mapper";
import { OptOutService, type OptOutRecord, type OptOutRepository } from "../src/modules/safety";
import {
  type HumanTakeoverRecord,
  type HumanTakeoverRepository,
  HumanTakeoverService,
  type RequestTakeoverInput,
} from "../src/modules/takeover";

class InMemoryJobRepository implements JobRepository {
  public readonly jobs = new Map<string, JobRecord>();
  public readonly contexts = new Map<string, ReminderSendContext>();
  public readonly sentRecords: Array<{ jobId: string; content: string; language: LanguageCode | null; providerMessageRef: string }> = [];
  public readonly suppressedRecords: Array<{ jobId: string; reason: string }> = [];
  private seq = 0;

  seedContext(ctx: ReminderSendContext): void {
    this.contexts.set(ctx.conversationId, ctx);
  }

  async scheduleJob(input: ScheduleJobInput): Promise<{ job: JobRecord; created: boolean }> {
    for (const existing of this.jobs.values()) {
      if (existing.dedupeKey === input.dedupeKey) {
        return { job: { ...existing }, created: false };
      }
    }

    const id = `job_${++this.seq}`;
    const job: JobRecord = {
      id,
      conversationId: input.conversationId,
      jobType: input.jobType,
      dedupeKey: input.dedupeKey,
      status: JobStatus.SCHEDULED,
      scheduledFor: input.scheduledFor,
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? 4,
      claimToken: null,
      leaseExpiresAt: null,
      lastErrorCode: null,
      providerMessageRef: null,
      executedAt: null,
      cancellationReason: null,
      metadata: input.metadata ?? null,
    };
    this.jobs.set(id, job);
    return { job: { ...job }, created: true };
  }

  async claimNextDueJob(
    claimToken: string,
    leaseDurationMs: number,
    now = new Date()
  ): Promise<ClaimedJobResult | null> {
    const candidates = [...this.jobs.values()]
      .filter((job) => {
        const dueScheduled =
          job.status === JobStatus.SCHEDULED && job.scheduledFor.getTime() <= now.getTime();
        const expiredProcessing =
          job.status === JobStatus.PROCESSING &&
          job.leaseExpiresAt !== null &&
          job.leaseExpiresAt.getTime() <= now.getTime();
        return dueScheduled || expiredProcessing;
      })
      .sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());

    const target = candidates[0];
    if (!target) {
      return null;
    }

    const recovered = target.status === JobStatus.PROCESSING;
    target.status = JobStatus.PROCESSING;
    target.claimToken = claimToken;
    target.leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
    target.attemptCount += 1;

    return {
      job: { ...target },
      claimToken,
      recoveredFromExpiredLease: recovered,
    };
  }

  async completeJob(
    jobId: string,
    claimToken: string,
    providerMessageRef?: string | null,
    now = new Date()
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== JobStatus.PROCESSING || job.claimToken !== claimToken) {
      return false;
    }
    job.status = JobStatus.COMPLETED;
    job.claimToken = null;
    job.leaseExpiresAt = null;
    job.executedAt = now;
    if (providerMessageRef) {
      job.providerMessageRef = providerMessageRef;
    }
    return true;
  }

  async saveProviderRef(
    jobId: string,
    claimToken: string,
    providerMessageRef: string
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== JobStatus.PROCESSING || job.claimToken !== claimToken) {
      return false;
    }
    job.providerMessageRef = providerMessageRef;
    return true;
  }

  async rescheduleForRetry(
    jobId: string,
    claimToken: string,
    nextScheduledFor: Date,
    errorCode: string
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== JobStatus.PROCESSING || job.claimToken !== claimToken) {
      return false;
    }
    job.status = JobStatus.SCHEDULED;
    job.scheduledFor = nextScheduledFor;
    job.claimToken = null;
    job.leaseExpiresAt = null;
    job.lastErrorCode = errorCode;
    return true;
  }

  async failJobPermanently(jobId: string, claimToken: string, errorCode: string): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== JobStatus.PROCESSING || job.claimToken !== claimToken) {
      return false;
    }
    job.status = JobStatus.FAILED;
    job.claimToken = null;
    job.leaseExpiresAt = null;
    job.lastErrorCode = errorCode;
    return true;
  }

  async cancelJob(jobId: string, claimToken: string | null, reason: string): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return false;
    }
    if (claimToken !== null && (job.status !== JobStatus.PROCESSING || job.claimToken !== claimToken)) {
      return false;
    }
    if (
      claimToken === null &&
      job.status !== JobStatus.SCHEDULED &&
      job.status !== JobStatus.PROCESSING
    ) {
      return false;
    }
    job.status = JobStatus.CANCELLED;
    job.claimToken = null;
    job.leaseExpiresAt = null;
    job.cancellationReason = reason;
    return true;
  }

  async cancelScheduledJobsForConversation(conversationId: string, reason: string): Promise<number> {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (job.conversationId === conversationId && job.status === JobStatus.SCHEDULED) {
        job.status = JobStatus.CANCELLED;
        job.cancellationReason = reason;
        count += 1;
      }
    }
    return count;
  }

  async findJobsByConversation(brandId: string, conversationId: string): Promise<JobRecord[]> {
    const ctx = this.contexts.get(conversationId);
    if (!ctx || ctx.brandId !== brandId) {
      return [];
    }
    return [...this.jobs.values()]
      .filter((j) => j.conversationId === conversationId)
      .map((j) => ({ ...j }));
  }

  async loadReminderContext(conversationId: string): Promise<ReminderSendContext | null> {
    const ctx = this.contexts.get(conversationId);
    return ctx ? { ...ctx } : null;
  }

  async recordReminderSent(params: {
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    conversationId: string;
    jobId: string;
    content: string;
    language: LanguageCode | null;
    providerMessageRef: string;
  }): Promise<void> {
    this.sentRecords.push({
      jobId: params.jobId,
      content: params.content,
      language: params.language,
      providerMessageRef: params.providerMessageRef,
    });
    const ctx = this.contexts.get(params.conversationId);
    if (ctx) {
      ctx.reminderCount += 1;
    }
  }

  async recordReminderSuppressed(params: {
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    conversationId: string;
    jobId: string;
    reason: string;
  }): Promise<void> {
    this.suppressedRecords.push({ jobId: params.jobId, reason: params.reason });
  }
}

class InMemoryOptOutRepository implements OptOutRepository {
  private readonly records: OptOutRecord[] = [];
  private seq = 0;

  async findActiveOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    return (
      this.records.find(
        (r) =>
          r.brandId === brandId && r.phoneHash === phoneHash && r.status === OptOutStatus.ACTIVE
      ) ?? null
    );
  }

  async upsertActiveOptOut(params: {
    brandId: string;
    customerId: string | null;
    phoneHash: string;
    source: string;
  }): Promise<OptOutRecord> {
    const existing = await this.findActiveOptOut(params.brandId, params.phoneHash);
    if (existing) {
      return existing;
    }
    const created: OptOutRecord = {
      id: `opt_${++this.seq}`,
      brandId: params.brandId,
      customerId: params.customerId,
      phoneHash: params.phoneHash,
      status: OptOutStatus.ACTIVE,
      source: params.source,
      optedOutAt: new Date(),
      revokedAt: null,
    };
    this.records.push(created);
    return created;
  }

  async revokeOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const existing = await this.findActiveOptOut(brandId, phoneHash);
    if (!existing) {
      return null;
    }
    existing.status = OptOutStatus.REVOKED;
    existing.revokedAt = new Date();
    return existing;
  }

  async suppressCustomerConversationsAndReminders(): Promise<{
    cancelledReminders: number;
    suppressedConversations: number;
  }> {
    return { cancelledReminders: 0, suppressedConversations: 0 };
  }
}

class InMemoryTakeoverRepository implements HumanTakeoverRepository {
  public readonly takeovers = new Map<string, HumanTakeoverRecord>();
  public readonly conversations = new Map<
    string,
    {
      id: string;
      brandId: string;
      shipmentId: string;
      ndrEventId: string;
      status: ConversationStatus;
      isAiPaused: boolean;
    }
  >();
  private seq = 0;

  constructor(private readonly jobRepo?: InMemoryJobRepository) {}

  seedConversation(conv: {
    id: string;
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    status: ConversationStatus;
    isAiPaused: boolean;
  }): void {
    this.conversations.set(conv.id, { ...conv });
  }

  async findActiveByConversation(
    brandId: string,
    conversationId: string
  ): Promise<HumanTakeoverRecord | null> {
    const active = new Set<HumanTakeoverStatus>([
      HumanTakeoverStatus.REQUESTED,
      HumanTakeoverStatus.ASSIGNED,
      HumanTakeoverStatus.IN_PROGRESS,
      HumanTakeoverStatus.ACTIVE,
    ]);
    for (const t of this.takeovers.values()) {
      if (t.brandId === brandId && t.conversationId === conversationId && active.has(t.status)) {
        return { ...t };
      }
    }
    return null;
  }

  async findById(brandId: string, takeoverId: string): Promise<HumanTakeoverRecord | null> {
    const t = this.takeovers.get(takeoverId);
    if (!t || t.brandId !== brandId) {
      return null;
    }
    return { ...t };
  }

  async listByConversation(brandId: string, conversationId: string): Promise<HumanTakeoverRecord[]> {
    return [...this.takeovers.values()]
      .filter((t) => t.brandId === brandId && t.conversationId === conversationId)
      .map((t) => ({ ...t }));
  }

  async createTakeoverAndPauseAi(input: RequestTakeoverInput): Promise<HumanTakeoverRecord> {
    const conv = this.conversations.get(input.conversationId);
    if (!conv || conv.brandId !== input.brandId || conv.shipmentId !== input.shipmentId) {
      throw new Error("Conversation not found for tenant.");
    }
    conv.status = ConversationStatus.HUMAN_TAKEOVER;
    conv.isAiPaused = true;
    await this.jobRepo?.cancelScheduledJobsForConversation(
      input.conversationId,
      "HUMAN_TAKEOVER_ACTIVE"
    );

    const record: HumanTakeoverRecord = {
      id: `takeover_${++this.seq}`,
      brandId: input.brandId,
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      operatorRef: input.operatorRef ?? null,
      reason: input.reason,
      status: input.operatorRef ? HumanTakeoverStatus.ASSIGNED : HumanTakeoverStatus.REQUESTED,
      resolutionNotes: null,
      startedAt: new Date(),
      endedAt: null,
    };
    this.takeovers.set(record.id, record);
    return { ...record };
  }

  async updateTakeoverStatus(params: {
    brandId: string;
    takeoverId: string;
    status: HumanTakeoverStatus;
    operatorRef?: string | null;
    resolutionNotes?: string | null;
    endedAt?: Date | null;
  }): Promise<HumanTakeoverRecord> {
    const t = this.takeovers.get(params.takeoverId);
    if (!t || t.brandId !== params.brandId) {
      throw new Error("Takeover not found");
    }
    t.status = params.status;
    if (params.operatorRef !== undefined) t.operatorRef = params.operatorRef;
    if (params.resolutionNotes !== undefined) t.resolutionNotes = params.resolutionNotes;
    if (params.endedAt !== undefined) t.endedAt = params.endedAt;
    return { ...t };
  }

  async resumeConversationAutomation(params: {
    brandId: string;
    conversationId: string;
  }): Promise<{ conversationStatus: ConversationStatus; isAiPaused: boolean }> {
    const conv = this.conversations.get(params.conversationId);
    if (!conv || conv.brandId !== params.brandId) {
      throw new Error("Conversation not found");
    }
    conv.isAiPaused = false;
    conv.status = ConversationStatus.AWAITING_CUSTOMER;
    return { conversationStatus: conv.status, isAiPaused: conv.isAiPaused };
  }

  async getConversationSafetyState(brandId: string, conversationId: string) {
    const conv = this.conversations.get(conversationId);
    if (!conv || conv.brandId !== brandId) {
      return null;
    }
    return { ...conv };
  }
}

function makeReminderContext(overrides: Partial<ReminderSendContext> = {}): ReminderSendContext {
  return {
    brandId: "brand_1",
    tenantKeyId: "tenant_1",
    customerId: "cust_1",
    customerPhoneHash: "hash_cust_1",
    hasReliablePhoneIdentity: true,
    shipmentId: "ship_1",
    awb: "AWB1001",
    shipmentStatus: ShipmentStatus.NDR_OPEN,
    ndrEventId: "ndr_1",
    ndrReasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
    ndrProcessingStatus: NdrProcessingStatus.IN_PROGRESS,
    conversationId: "conv_1",
    conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
    detectedLanguage: LanguageCode.EN,
    isAiPaused: false,
    reminderCount: 0,
    hasCustomerReplyAfterOutreach: false,
    hasActiveTakeover: false,
    isCustomerOptedOut: false,
    brandConfig: null,
    ...overrides,
  };
}

describe("Phase 08: Background Jobs, Reminders & Human Takeover", () => {
  it("prevents duplicate reminder scheduling via dedupeKey and enforces at-most-one reminder", async () => {
    const repo = new InMemoryJobRepository();
    repo.seedContext(makeReminderContext());
    const provider: OutboundMessageProvider = {
      sendMessage: vi.fn(async () => ({ providerMessageRef: "wa_msg_1", acceptedAt: new Date() })),
    };
    const service = new ReminderService(repo, provider);

    const first = await service.scheduleReminderForConversation({
      conversationId: "conv_1",
      delayMinutes: 15,
      now: new Date("2026-12-22T10:00:00.000Z"),
    });
    const second = await service.scheduleReminderForConversation({
      conversationId: "conv_1",
      delayMinutes: 15,
      now: new Date("2026-12-22T10:05:00.000Z"),
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
    expect(first.job.dedupeKey).toBe(buildReminderDedupeKey("conv_1"));
  });

  it("claims jobs atomically across concurrent workers and recovers expired leases without double-sending after provider accept", async () => {
    const repo = new InMemoryJobRepository();
    repo.seedContext(makeReminderContext());
    const sendSpy = vi.fn(async (req: OutboundSendRequest) => ({
      providerMessageRef: `wa_${req.idempotencyKey}`,
      acceptedAt: new Date(),
    }));
    const provider: OutboundMessageProvider = { sendMessage: sendSpy };
    const service = new ReminderService(repo, provider);

    const t0 = new Date("2026-12-22T10:00:00.000Z");
    await service.scheduleReminderForConversation({
      conversationId: "conv_1",
      delayMinutes: 10,
      now: t0,
    });

    const dueAt = new Date("2026-12-22T10:11:00.000Z");
    const [claimA, claimB] = await Promise.all([
      repo.claimNextDueJob("claim_worker_a", 30_000, dueAt),
      repo.claimNextDueJob("claim_worker_b", 30_000, dueAt),
    ]);

    expect(claimA).not.toBeNull();
    expect(claimB).toBeNull();

    // Simulate worker A crashing AFTER saving providerMessageRef
    await repo.saveProviderRef(claimA!.job.id, "claim_worker_a", "wa_accepted_before_crash");

    // Stale worker A cannot complete after lease expiry & reclaim by worker B
    const afterLeaseExpiry = new Date("2026-12-22T10:12:00.000Z");
    const reclaimed = await repo.claimNextDueJob("claim_worker_b", 30_000, afterLeaseExpiry);
    expect(reclaimed).not.toBeNull();
    expect(reclaimed?.recoveredFromExpiredLease).toBe(true);
    expect(reclaimed?.claimToken).toBe("claim_worker_b");

    const staleComplete = await repo.completeJob(claimA!.job.id, "claim_worker_a", "wa_stale");
    expect(staleComplete).toBe(false);

    // Worker B reconciles using saved providerMessageRef without calling provider again
    const outcome = await service.processReminderJob(reclaimed!.job, reclaimed!.claimToken);
    expect(outcome.outcome).toBe("RECONCILED");
    expect(sendSpy).toHaveBeenCalledTimes(0);
    expect(repo.jobs.get(reclaimed!.job.id)?.status).toBe(JobStatus.COMPLETED);
  });

  it("retries transient outbound errors with bounded backoff and fails permanently on non-retryable errors", async () => {
    const repo = new InMemoryJobRepository();
    repo.seedContext(makeReminderContext());

    let attempt = 0;
    const provider: OutboundMessageProvider = {
      sendMessage: vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new OutboundProviderError("Temporary gateway timeout", "PROVIDER_TIMEOUT", {
            retryable: true,
          });
        }
        return { providerMessageRef: "wa_retry_ok", acceptedAt: new Date() };
      }),
    };
    const service = new ReminderService(repo, provider);
    const worker = new BackgroundJobWorker(repo, service, {
      pollIntervalMs: 1000,
      concurrency: 2,
      leaseDurationMs: 30_000,
      retryBaseDelayMs: 500,
      retryMaxDelayMs: 5000,
    });

    const t0 = new Date("2026-12-22T10:00:00.000Z");
    const { job } = await service.scheduleReminderForConversation({
      conversationId: "conv_1",
      delayMinutes: 0,
      now: t0,
    });

    // Tick 1: hits transient error -> rescheduled
    await worker.tick(t0);
    const afterFirst = repo.jobs.get(job.id)!;
    expect(afterFirst.status).toBe(JobStatus.SCHEDULED);
    expect(afterFirst.lastErrorCode).toBe("PROVIDER_TIMEOUT");
    expect(afterFirst.scheduledFor.getTime()).toBeGreaterThan(t0.getTime());

    // Tick 2 after retry time -> succeeds
    await worker.tick(new Date(afterFirst.scheduledFor.getTime() + 10));
    const afterSecond = repo.jobs.get(job.id)!;
    expect(afterSecond.status).toBe(JobStatus.COMPLETED);
    expect(worker.getMetrics().remindersSent).toBe(1);
    expect(worker.getMetrics().jobsRetried).toBe(1);

    // Now test non-retryable error -> FAILED immediately
    const repo2 = new InMemoryJobRepository();
    repo2.seedContext(makeReminderContext({ conversationId: "conv_perm" }));
    const permProvider: OutboundMessageProvider = {
      sendMessage: vi.fn(async () => {
        throw new OutboundProviderError("Invalid template", "TEMPLATE_REJECTED", {
          retryable: false,
        });
      }),
    };
    const worker2 = new BackgroundJobWorker(repo2, new ReminderService(repo2, permProvider), {
      pollIntervalMs: 1000,
      concurrency: 1,
      leaseDurationMs: 30_000,
    });
    const { job: permJob } = await new ReminderService(repo2, permProvider).scheduleReminderForConversation({
      conversationId: "conv_perm",
      delayMinutes: 0,
      now: t0,
    });
    await worker2.tick(t0);
    expect(repo2.jobs.get(permJob.id)?.status).toBe(JobStatus.FAILED);
    expect(worker2.getMetrics().jobsFailed).toBe(1);
  });

  it("enforces send-time opt-out, reply, takeover, resolution, and missing-phone suppression", async () => {
    const sendSpy = vi.fn(async () => ({ providerMessageRef: "wa_never", acceptedAt: new Date() }));
    const provider: OutboundMessageProvider = { sendMessage: sendSpy };

    const scenarios: Array<{
      name: string;
      ctx: ReminderSendContext;
      expectedReason: string;
      preOptOut?: boolean;
    }> = [
      {
        name: "customer opted out after scheduling",
        ctx: makeReminderContext({ conversationId: "c_opt" }),
        expectedReason: "CUSTOMER_OPTED_OUT",
        preOptOut: true,
      },
      {
        name: "customer replied before reminder",
        ctx: makeReminderContext({ conversationId: "c_rep", hasCustomerReplyAfterOutreach: true }),
        expectedReason: "CUSTOMER_ALREADY_REPLIED",
      },
      {
        name: "human takeover active",
        ctx: makeReminderContext({ conversationId: "c_to", hasActiveTakeover: true }),
        expectedReason: "HUMAN_TAKEOVER_ACTIVE",
      },
      {
        name: "shipment already resolved",
        ctx: makeReminderContext({
          conversationId: "c_ship",
          shipmentStatus: ShipmentStatus.REATTEMPT_SCHEDULED,
        }),
        expectedReason: "SHIPMENT_REATTEMPT_SCHEDULED",
      },
      {
        name: "missing reliable phone identity",
        ctx: makeReminderContext({
          conversationId: "c_nophone",
          hasReliablePhoneIdentity: false,
        }),
        expectedReason: "MISSING_PHONE_IDENTITY",
      },
      {
        name: "reminder already sent once",
        ctx: makeReminderContext({ conversationId: "c_once", reminderCount: 1 }),
        expectedReason: "MAX_ONE_REMINDER_REACHED",
      },
    ];

    for (const sc of scenarios) {
      const scOptOutRepo = new InMemoryOptOutRepository();
      const scOptOutService = new OptOutService(scOptOutRepo);
      const repo = new InMemoryJobRepository();
      // Seed eligible context at schedule time, then mutate to test send-time suppression
      repo.seedContext(makeReminderContext({ conversationId: sc.ctx.conversationId }));

      const service = new ReminderService(repo, provider, scOptOutService);
      const { job } = await service.scheduleReminderForConversation({
        conversationId: sc.ctx.conversationId,
        delayMinutes: 0,
      });

      // Now apply the post-schedule state change (opt-out, reply, takeover, resolution, etc.)
      repo.seedContext(sc.ctx);
      if (sc.preOptOut) {
        await scOptOutService.enforceOptOut({
          identity: {
            brandId: sc.ctx.brandId,
            customerId: sc.ctx.customerId,
            phoneHash: sc.ctx.customerPhoneHash,
            hasReliablePhoneIdentity: sc.ctx.hasReliablePhoneIdentity,
          },
          source: "CUSTOMER_STOP_COMMAND",
          conversationId: sc.ctx.conversationId,
        });
      }

      const claimed = await repo.claimNextDueJob("claim_1", 30_000, new Date(Date.now() + 1000));
      const res = await service.processReminderJob(claimed!.job, claimed!.claimToken);

      expect(res.outcome, sc.name).toBe("SUPPRESSED");
      expect(res.reason, sc.name).toBe(sc.expectedReason);
      expect(repo.jobs.get(job!.id)?.status, sc.name).toBe(JobStatus.CANCELLED);
    }

    expect(sendSpy).toHaveBeenCalledTimes(0);
  });

  it("uses unique per-shipment/customer sentinels for missing phones so unrelated customers never collide", () => {
    const recA = normalizeTmsNdrRecord(
      {
        ndr_id: "NDR_NOPHONE_1",
        awb: "AWB_MISS_1",
        reason_code: "CUSTOMER_NOT_REACHABLE",
        attempt_no: 1,
        attempted_at: "2026-12-22T09:00:00Z",
        payment_mode: "COD",
        customer: { name: "Customer A" },
        address: { line1: "Line 1", pincode: "560001" },
      },
      { phoneHashSecret: "test_secret_123456" }
    );
    const recB = normalizeTmsNdrRecord(
      {
        ndr_id: "NDR_NOPHONE_2",
        awb: "AWB_MISS_2",
        reason_code: "CUSTOMER_NOT_REACHABLE",
        attempt_no: 1,
        attempted_at: "2026-12-22T09:05:00Z",
        payment_mode: "COD",
        customer: { name: "Customer B" },
        address: { line1: "Line 2", pincode: "560002" },
      },
      { phoneHashSecret: "test_secret_123456" }
    );

    expect(recA.customer.hasPhone).toBe(false);
    expect(recB.customer.hasPhone).toBe(false);
    expect(recA.customer.phoneHash).not.toBe(recB.customer.phoneHash);
  });

  it("manages human takeover lifecycle, keeps AI paused on resolution, and enforces tenant isolation", async () => {
    const jobRepo = new InMemoryJobRepository();
    const takeoverRepo = new InMemoryTakeoverRepository(jobRepo);
    takeoverRepo.seedConversation({
      id: "conv_t1",
      brandId: "brand_a",
      shipmentId: "ship_a",
      ndrEventId: "ndr_a",
      status: ConversationStatus.AWAITING_CUSTOMER,
      isAiPaused: false,
    });
    await jobRepo.scheduleJob({
      conversationId: "conv_t1",
      jobType: JobType.REMINDER,
      dedupeKey: buildReminderDedupeKey("conv_t1"),
      scheduledFor: new Date("2026-12-22T12:00:00Z"),
    });

    const service = new HumanTakeoverService(takeoverRepo);

    const req1 = await service.requestTakeover({
      brandId: "brand_a",
      shipmentId: "ship_a",
      conversationId: "conv_t1",
      reason: "Customer asked for human supervisor",
    });
    expect(req1.created).toBe(true);
    expect(req1.takeover.status).toBe(HumanTakeoverStatus.REQUESTED);
    expect(takeoverRepo.conversations.get("conv_t1")?.isAiPaused).toBe(true);
    expect([...jobRepo.jobs.values()][0]?.status).toBe(JobStatus.CANCELLED);

    // Duplicate takeover request is idempotent
    const req2 = await service.requestTakeover({
      brandId: "brand_a",
      shipmentId: "ship_a",
      conversationId: "conv_t1",
      reason: "Duplicate escalation",
    });
    expect(req2.created).toBe(false);
    expect(req2.takeover.id).toBe(req1.takeover.id);

    // Cannot resume automation while takeover is still active
    await expect(
      service.resumeAutomation({
        brandId: "brand_a",
        conversationId: "conv_t1",
        actorId: "ops_user_1",
      })
    ).rejects.toThrow(/Cannot resume automation while an active human takeover exists/);

    // Resolving keeps AI paused
    const resolved = await service.resolveTakeover({
      brandId: "brand_a",
      takeoverId: req1.takeover.id,
      resolutionNotes: "Verified delivery slot with courier",
    });
    expect(resolved.status).toBe(HumanTakeoverStatus.RESOLVED);
    expect(takeoverRepo.conversations.get("conv_t1")?.isAiPaused).toBe(true);

    // Cross-brand access returns empty / fails mutation
    const crossBrand = await service.getTakeoverState("brand_b", "conv_t1");
    expect(crossBrand.active).toBeNull();
    expect(crossBrand.history).toHaveLength(0);
    await expect(
      service.resumeAutomation({
        brandId: "brand_b",
        conversationId: "conv_t1",
        actorId: "ops_user_1",
      })
    ).rejects.toThrow(/not found/i);

    // Explicit resume unpauses AI
    const resumed = await service.resumeAutomation({
      brandId: "brand_a",
      conversationId: "conv_t1",
      actorId: "ops_user_1",
    });
    expect(resumed.isAiPaused).toBe(false);
    expect(resumed.conversationStatus).toBe(ConversationStatus.AWAITING_CUSTOMER);
  });

  it("protects /api/internal routes with INTERNAL_API_TOKEN (fail-closed) and supports authorized operations", async () => {
    const jobRepo = new InMemoryJobRepository();
    const takeoverRepo = new InMemoryTakeoverRepository(jobRepo);
    takeoverRepo.seedConversation({
      id: "conv_http",
      brandId: "brand_http",
      shipmentId: "ship_http",
      ndrEventId: "ndr_http",
      status: ConversationStatus.AWAITING_CUSTOMER,
      isAiPaused: false,
    });
    const takeoverService = new HumanTakeoverService(takeoverRepo);

    // Fail-closed when token not configured
    const disabledApp = createApp({
      internalOperations: { takeoverService, jobRepository: jobRepo },
    });
    const disabledRes = await request(disabledApp).get("/api/internal/takeovers/conv_http?brandId=brand_http");
    expect(disabledRes.status).toBe(503);

    // Configured token
    const app = createApp({
      internalOperations: {
        takeoverService,
        jobRepository: jobRepo,
        internalApiToken: "super-secret-internal-token",
      },
    });

    const unauthRes = await request(app).get("/api/internal/takeovers/conv_http?brandId=brand_http");
    expect(unauthRes.status).toBe(401);

    const createRes = await request(app)
      .post("/api/internal/takeovers")
      .set("Authorization", "Bearer super-secret-internal-token")
      .send({
        brandId: "brand_http",
        shipmentId: "ship_http",
        conversationId: "conv_http",
        reason: "Escalated via ops console",
      });
    expect(createRes.status).toBe(201);
    const takeoverId = createRes.body.data.takeover.id as string;

    const resolveRes = await request(app)
      .post(`/api/internal/takeovers/${takeoverId}/resolve`)
      .set("Authorization", "Bearer super-secret-internal-token")
      .send({ brandId: "brand_http", resolutionNotes: "Handled" });
    expect(resolveRes.status).toBe(200);

    const resumeRes = await request(app)
      .post("/api/internal/conversations/conv_http/resume")
      .set("Authorization", "Bearer super-secret-internal-token")
      .send({ brandId: "brand_http", actorId: "ops_lead" });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.data.isAiPaused).toBe(false);
  });

  it("supports graceful shutdown waiting for in-flight worker jobs", async () => {
    const repo = new InMemoryJobRepository();
    repo.seedContext(makeReminderContext({ conversationId: "conv_shutdown" }));
    let resolveSend!: () => void;
    const sendStarted = new Promise<void>((r) => {
      resolveSend = r;
    });

    const provider: OutboundMessageProvider = {
      sendMessage: vi.fn(async () => {
        resolveSend();
        await new Promise((r) => setTimeout(r, 30));
        return { providerMessageRef: "wa_graceful", acceptedAt: new Date() };
      }),
    };
    const service = new ReminderService(repo, provider);
    const worker = new BackgroundJobWorker(repo, service, {
      pollIntervalMs: 5000,
      concurrency: 1,
      leaseDurationMs: 30_000,
    });

    await service.scheduleReminderForConversation({
      conversationId: "conv_shutdown",
      delayMinutes: 0,
      now: new Date(Date.now() - 1000),
    });

    worker.start();
    await sendStarted;
    await worker.stop();

    expect(worker.getMetrics().remindersSent).toBe(1);
    expect(worker.getMetrics().jobsCompleted).toBe(1);
  });
});
