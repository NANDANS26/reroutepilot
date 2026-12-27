import {
  ConversationStatus,
  HumanTakeoverStatus,
  JobStatus,
  MessageSenderType,
  OptOutStatus,
  Prisma,
  PrismaClient,
  TimelineActorType,
} from "@prisma/client";
import { sanitizeMetadata } from "../safety";
import type {
  ClaimedJobResult,
  JobRecord,
  ReminderSendContext,
  ScheduleJobInput,
} from "./jobs.types";

export interface JobRepository {
  scheduleJob(input: ScheduleJobInput): Promise<{ job: JobRecord; created: boolean }>;
  claimNextDueJob(
    claimToken: string,
    leaseDurationMs: number,
    now?: Date
  ): Promise<ClaimedJobResult | null>;
  completeJob(
    jobId: string,
    claimToken: string,
    providerMessageRef?: string | null,
    now?: Date
  ): Promise<boolean>;
  saveProviderRef(jobId: string, claimToken: string, providerMessageRef: string): Promise<boolean>;
  rescheduleForRetry(
    jobId: string,
    claimToken: string,
    nextScheduledFor: Date,
    errorCode: string
  ): Promise<boolean>;
  failJobPermanently(jobId: string, claimToken: string, errorCode: string): Promise<boolean>;
  cancelJob(jobId: string, claimToken: string | null, reason: string): Promise<boolean>;
  cancelScheduledJobsForConversation(conversationId: string, reason: string): Promise<number>;
  findJobsByConversation(brandId: string, conversationId: string): Promise<JobRecord[]>;
  loadReminderContext(conversationId: string): Promise<ReminderSendContext | null>;
  recordReminderSent(params: {
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    conversationId: string;
    jobId: string;
    content: string;
    language: ReminderSendContext["detectedLanguage"];
    providerMessageRef: string;
  }): Promise<void>;
  recordReminderSuppressed(params: {
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    conversationId: string;
    jobId: string;
    reason: string;
  }): Promise<void>;
}

function isUniqueError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
  );
}

interface RawClaimRow {
  id: string;
  status: string;
}

export class PrismaJobRepository implements JobRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private mapJob(row: {
    id: string;
    conversationId: string;
    jobType: JobRecord["jobType"];
    dedupeKey: string;
    status: JobStatus;
    scheduledFor: Date;
    attemptCount: number;
    maxAttempts: number;
    claimToken: string | null;
    leaseExpiresAt: Date | null;
    lastErrorCode: string | null;
    providerMessageRef: string | null;
    executedAt: Date | null;
    cancellationReason: string | null;
    metadata: Prisma.JsonValue | null;
  }): JobRecord {
    return {
      ...row,
      metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    };
  }

  async scheduleJob(input: ScheduleJobInput): Promise<{ job: JobRecord; created: boolean }> {
    const existing = await this.prisma.reminderJob.findUnique({
      where: { dedupeKey: input.dedupeKey },
    });
    if (existing) {
      return { job: this.mapJob(existing), created: false };
    }

    try {
      const created = await this.prisma.reminderJob.create({
        data: {
          conversationId: input.conversationId,
          jobType: input.jobType,
          dedupeKey: input.dedupeKey,
          status: JobStatus.SCHEDULED,
          scheduledFor: input.scheduledFor,
          maxAttempts: input.maxAttempts ?? 3,
          metadata: sanitizeMetadata(input.metadata) as Prisma.InputJsonValue | undefined,
        },
      });
      return { job: this.mapJob(created), created: true };
    } catch (error) {
      if (isUniqueError(error)) {
        const raceRow = await this.prisma.reminderJob.findUniqueOrThrow({
          where: { dedupeKey: input.dedupeKey },
        });
        return { job: this.mapJob(raceRow), created: false };
      }
      throw error;
    }
  }

  /**
   * Atomically claims either a due SCHEDULED job or an expired PROCESSING lease
   * using PostgreSQL `FOR UPDATE SKIP LOCKED` inside a transaction.
   */
  async claimNextDueJob(
    claimToken: string,
    leaseDurationMs: number,
    now: Date = new Date()
  ): Promise<ClaimedJobResult | null> {
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

    return this.prisma.$transaction(async (tx) => {
      const candidates = await tx.$queryRaw<RawClaimRow[]>`
        SELECT id, status::text AS status
        FROM "reminder_jobs"
        WHERE (
          "status" = 'SCHEDULED'
          AND "scheduled_for" <= ${now}
        ) OR (
          "status" = 'PROCESSING'
          AND "lease_expires_at" IS NOT NULL
          AND "lease_expires_at" <= ${now}
        )
        ORDER BY "scheduled_for" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      `;

      const candidate = candidates[0];
      if (!candidate) {
        return null;
      }

      const recoveredFromExpiredLease = candidate.status === JobStatus.PROCESSING;

      const updated = await tx.reminderJob.update({
        where: { id: candidate.id },
        data: {
          status: JobStatus.PROCESSING,
          claimToken,
          leaseExpiresAt,
          attemptCount: { increment: 1 },
        },
      });

      return {
        job: this.mapJob(updated),
        claimToken,
        recoveredFromExpiredLease,
      };
    });
  }

  async saveProviderRef(
    jobId: string,
    claimToken: string,
    providerMessageRef: string
  ): Promise<boolean> {
    const res = await this.prisma.reminderJob.updateMany({
      where: { id: jobId, status: JobStatus.PROCESSING, claimToken },
      data: { providerMessageRef },
    });
    return res.count === 1;
  }

  async completeJob(
    jobId: string,
    claimToken: string,
    providerMessageRef?: string | null,
    now: Date = new Date()
  ): Promise<boolean> {
    const res = await this.prisma.reminderJob.updateMany({
      where: { id: jobId, status: JobStatus.PROCESSING, claimToken },
      data: {
        status: JobStatus.COMPLETED,
        claimToken: null,
        leaseExpiresAt: null,
        executedAt: now,
        lastErrorCode: null,
        ...(providerMessageRef ? { providerMessageRef } : {}),
      },
    });
    return res.count === 1;
  }

  async rescheduleForRetry(
    jobId: string,
    claimToken: string,
    nextScheduledFor: Date,
    errorCode: string
  ): Promise<boolean> {
    const res = await this.prisma.reminderJob.updateMany({
      where: { id: jobId, status: JobStatus.PROCESSING, claimToken },
      data: {
        status: JobStatus.SCHEDULED,
        scheduledFor: nextScheduledFor,
        claimToken: null,
        leaseExpiresAt: null,
        lastErrorCode: errorCode,
      },
    });
    return res.count === 1;
  }

  async failJobPermanently(
    jobId: string,
    claimToken: string,
    errorCode: string
  ): Promise<boolean> {
    const res = await this.prisma.reminderJob.updateMany({
      where: { id: jobId, status: JobStatus.PROCESSING, claimToken },
      data: {
        status: JobStatus.FAILED,
        claimToken: null,
        leaseExpiresAt: null,
        lastErrorCode: errorCode,
      },
    });
    return res.count === 1;
  }

  async cancelJob(
    jobId: string,
    claimToken: string | null,
    reason: string
  ): Promise<boolean> {
    const where: Prisma.ReminderJobWhereInput = claimToken
      ? { id: jobId, status: JobStatus.PROCESSING, claimToken }
      : { id: jobId, status: { in: [JobStatus.SCHEDULED, JobStatus.PROCESSING] } };

    const res = await this.prisma.reminderJob.updateMany({
      where,
      data: {
        status: JobStatus.CANCELLED,
        claimToken: null,
        leaseExpiresAt: null,
        cancellationReason: reason,
      },
    });
    return res.count === 1;
  }

  async cancelScheduledJobsForConversation(
    conversationId: string,
    reason: string
  ): Promise<number> {
    const res = await this.prisma.reminderJob.updateMany({
      where: {
        conversationId,
        status: JobStatus.SCHEDULED,
      },
      data: {
        status: JobStatus.CANCELLED,
        cancellationReason: reason,
      },
    });
    return res.count;
  }

  async findJobsByConversation(
    brandId: string,
    conversationId: string
  ): Promise<JobRecord[]> {
    const rows = await this.prisma.reminderJob.findMany({
      where: {
        conversationId,
        conversation: { brandId },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => this.mapJob(r));
  }

  async loadReminderContext(conversationId: string): Promise<ReminderSendContext | null> {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        shipment: {
          include: {
            customer: { select: { id: true, phoneHash: true, phoneLast4: true } },
          },
        },
        ndrEvent: true,
        brand: {
          include: {
            configs: {
              where: { isActive: true },
              orderBy: { version: "desc" },
              take: 1,
            },
          },
        },
        humanTakeovers: {
          where: {
            status: {
              in: [
                HumanTakeoverStatus.REQUESTED,
                HumanTakeoverStatus.ASSIGNED,
                HumanTakeoverStatus.IN_PROGRESS,
                HumanTakeoverStatus.ACTIVE,
              ],
            },
          },
          take: 1,
        },
        messages: {
          where: { senderType: MessageSenderType.CUSTOMER },
          take: 1,
        },
      },
    });

    if (!conv) {
      return null;
    }

    const activeOptOut = await this.prisma.customerOptOut.findUnique({
      where: {
        brandId_phoneHash: {
          brandId: conv.brandId,
          phoneHash: conv.shipment.customer.phoneHash,
        },
      },
    });

    const cfg = conv.brand.configs[0] ?? null;

    return {
      brandId: conv.brandId,
      tenantKeyId: conv.shipment.tenantKeyId,
      customerId: conv.shipment.customer.id,
      customerPhoneHash: conv.shipment.customer.phoneHash,
      hasReliablePhoneIdentity: Boolean(conv.shipment.customer.phoneLast4),
      shipmentId: conv.shipmentId,
      awb: conv.shipment.awb,
      shipmentStatus: conv.shipment.status,
      ndrEventId: conv.ndrEventId,
      ndrReasonCode: conv.ndrEvent.reasonCode,
      ndrProcessingStatus: conv.ndrEvent.processingStatus,
      conversationId: conv.id,
      conversationStatus: conv.status,
      detectedLanguage: conv.detectedLanguage,
      isAiPaused: conv.isAiPaused,
      reminderCount: conv.reminderCount,
      hasCustomerReplyAfterOutreach: conv.messages.length > 0,
      hasActiveTakeover:
        conv.humanTakeovers.length > 0 ||
        conv.status === ConversationStatus.HUMAN_TAKEOVER,
      isCustomerOptedOut: activeOptOut?.status === OptOutStatus.ACTIVE,
      brandConfig: cfg
        ? {
            brandId: conv.brandId,
            version: cfg.version,
            communicationTone: cfg.communicationTone,
            supportedLanguages: cfg.supportedLanguages,
            allowedActions: cfg.allowedActions,
            maxReminders: cfg.maxReminders,
          }
        : null,
    };
  }

  async recordReminderSent(params: {
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    conversationId: string;
    jobId: string;
    content: string;
    language: ReminderSendContext["detectedLanguage"];
    providerMessageRef: string;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const latest = await tx.message.findFirst({
        where: { conversationId: params.conversationId },
        orderBy: { sequenceNo: "desc" },
        select: { sequenceNo: true },
      });

      await tx.message.create({
        data: {
          conversationId: params.conversationId,
          sequenceNo: (latest?.sequenceNo ?? 0) + 1,
          senderType: MessageSenderType.AI_AGENT,
          content: params.content,
          language: params.language,
          providerMessageRef: params.providerMessageRef,
          metadata: { reminderJobId: params.jobId },
        },
      });

      await tx.conversation.update({
        where: { id: params.conversationId },
        data: {
          reminderCount: { increment: 1 },
          lastActivityAt: new Date(),
        },
      });

      await tx.shipmentTimeline.create({
        data: {
          brandId: params.brandId,
          shipmentId: params.shipmentId,
          ndrEventId: params.ndrEventId,
          conversationId: params.conversationId,
          eventType: "REMINDER_SENT",
          description: "Automated follow-up reminder sent.",
          actorType: TimelineActorType.WORKER,
          metadata: { jobId: params.jobId },
        },
      });
    });
  }

  async recordReminderSuppressed(params: {
    brandId: string;
    shipmentId: string;
    ndrEventId: string;
    conversationId: string;
    jobId: string;
    reason: string;
  }): Promise<void> {
    await this.prisma.shipmentTimeline.create({
      data: {
        brandId: params.brandId,
        shipmentId: params.shipmentId,
        ndrEventId: params.ndrEventId,
        conversationId: params.conversationId,
        eventType: "REMINDER_SUPPRESSED",
        description: `Automated reminder suppressed (${params.reason}).`,
        actorType: TimelineActorType.WORKER,
        metadata: sanitizeMetadata({
          jobId: params.jobId,
          reason: params.reason,
        }) as Prisma.InputJsonValue,
      },
    });
  }
}
