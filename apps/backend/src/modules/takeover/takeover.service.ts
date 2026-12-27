import {
  ConversationStatus,
  HumanTakeoverStatus,
  JobStatus,
  Prisma,
  PrismaClient,
  TimelineActorType,
} from "@prisma/client";
import { logger } from "../../config/logger";
import { AppError } from "../../shared/appError";
import { sanitizeMetadata } from "../safety";

export const ACTIVE_TAKEOVER_STATUSES: HumanTakeoverStatus[] = [
  HumanTakeoverStatus.REQUESTED,
  HumanTakeoverStatus.ASSIGNED,
  HumanTakeoverStatus.IN_PROGRESS,
  HumanTakeoverStatus.ACTIVE,
];

export interface HumanTakeoverRecord {
  id: string;
  brandId: string;
  shipmentId: string;
  conversationId: string;
  operatorRef: string | null;
  reason: string;
  status: HumanTakeoverStatus;
  resolutionNotes: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

export interface RequestTakeoverInput {
  brandId: string;
  shipmentId: string;
  conversationId: string;
  ndrEventId?: string;
  reason: string;
  operatorRef?: string | null;
  actorId?: string | null;
}

export interface HumanTakeoverRepository {
  findActiveByConversation(
    brandId: string,
    conversationId: string
  ): Promise<HumanTakeoverRecord | null>;
  findById(brandId: string, takeoverId: string): Promise<HumanTakeoverRecord | null>;
  listByConversation(brandId: string, conversationId: string): Promise<HumanTakeoverRecord[]>;
  createTakeoverAndPauseAi(input: RequestTakeoverInput): Promise<HumanTakeoverRecord>;
  updateTakeoverStatus(params: {
    brandId: string;
    takeoverId: string;
    status: HumanTakeoverStatus;
    operatorRef?: string | null;
    resolutionNotes?: string | null;
    endedAt?: Date | null;
  }): Promise<HumanTakeoverRecord>;
  resumeConversationAutomation(params: {
    brandId: string;
    conversationId: string;
    actorId: string;
  }): Promise<{ conversationStatus: ConversationStatus; isAiPaused: boolean }>;
  getConversationSafetyState(
    brandId: string,
    conversationId: string
  ): Promise<{
    id: string;
    shipmentId: string;
    ndrEventId: string;
    status: ConversationStatus;
    isAiPaused: boolean;
  } | null>;
}

export class PrismaHumanTakeoverRepository implements HumanTakeoverRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findActiveByConversation(
    brandId: string,
    conversationId: string
  ): Promise<HumanTakeoverRecord | null> {
    return this.prisma.humanTakeover.findFirst({
      where: {
        brandId,
        conversationId,
        status: { in: ACTIVE_TAKEOVER_STATUSES },
      },
      orderBy: { startedAt: "desc" },
    });
  }

  async findById(brandId: string, takeoverId: string): Promise<HumanTakeoverRecord | null> {
    return this.prisma.humanTakeover.findFirst({
      where: { id: takeoverId, brandId },
    });
  }

  async listByConversation(
    brandId: string,
    conversationId: string
  ): Promise<HumanTakeoverRecord[]> {
    return this.prisma.humanTakeover.findMany({
      where: { brandId, conversationId },
      orderBy: { startedAt: "desc" },
    });
  }

  async getConversationSafetyState(brandId: string, conversationId: string) {
    return this.prisma.conversation.findFirst({
      where: { id: conversationId, brandId },
      select: {
        id: true,
        shipmentId: true,
        ndrEventId: true,
        status: true,
        isAiPaused: true,
      },
    });
  }

  async createTakeoverAndPauseAi(
    input: RequestTakeoverInput
  ): Promise<HumanTakeoverRecord> {
    return this.prisma.$transaction(async (tx) => {
      const conv = await tx.conversation.findFirst({
        where: {
          id: input.conversationId,
          brandId: input.brandId,
          shipmentId: input.shipmentId,
        },
      });
      if (!conv) {
        throw new AppError(
          "Conversation does not belong to the specified brand/shipment.",
          404,
          "CONVERSATION_NOT_FOUND"
        );
      }

      const existing = await tx.humanTakeover.findFirst({
        where: {
          brandId: input.brandId,
          conversationId: input.conversationId,
          status: { in: ACTIVE_TAKEOVER_STATUSES },
        },
      });
      if (existing) {
        return existing;
      }

      const initialStatus = input.operatorRef
        ? HumanTakeoverStatus.ASSIGNED
        : HumanTakeoverStatus.REQUESTED;

      const created = await tx.humanTakeover.create({
        data: {
          brandId: input.brandId,
          shipmentId: input.shipmentId,
          conversationId: input.conversationId,
          operatorRef: input.operatorRef ?? null,
          reason: input.reason,
          status: initialStatus,
        },
      });

      await tx.conversation.update({
        where: { id: input.conversationId },
        data: {
          isAiPaused: true,
          status: ConversationStatus.HUMAN_TAKEOVER,
          currentState: "ESCALATED",
        },
      });

      await tx.reminderJob.updateMany({
        where: {
          conversationId: input.conversationId,
          status: JobStatus.SCHEDULED,
        },
        data: {
          status: JobStatus.CANCELLED,
          cancellationReason: "HUMAN_TAKEOVER",
        },
      });

      await tx.shipmentTimeline.create({
        data: {
          brandId: input.brandId,
          shipmentId: input.shipmentId,
          ndrEventId: input.ndrEventId ?? conv.ndrEventId,
          conversationId: input.conversationId,
          eventType: "HUMAN_TAKEOVER_REQUESTED",
          description: "Conversation escalated to human takeover; AI paused and reminders cancelled.",
          actorType: TimelineActorType.SYSTEM,
          actorId: input.actorId ?? null,
          metadata: sanitizeMetadata({
            takeoverId: created.id,
            status: initialStatus,
          }) as Prisma.InputJsonValue,
        },
      });

      return created;
    });
  }

  async updateTakeoverStatus(params: {
    brandId: string;
    takeoverId: string;
    status: HumanTakeoverStatus;
    operatorRef?: string | null;
    resolutionNotes?: string | null;
    endedAt?: Date | null;
  }): Promise<HumanTakeoverRecord> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.humanTakeover.findFirst({
        where: { id: params.takeoverId, brandId: params.brandId },
      });
      if (!existing) {
        throw new AppError("Human takeover record not found.", 404, "TAKEOVER_NOT_FOUND");
      }

      const updated = await tx.humanTakeover.update({
        where: { id: existing.id },
        data: {
          status: params.status,
          ...(params.operatorRef !== undefined ? { operatorRef: params.operatorRef } : {}),
          ...(params.resolutionNotes !== undefined
            ? { resolutionNotes: params.resolutionNotes }
            : {}),
          ...(params.endedAt !== undefined ? { endedAt: params.endedAt } : {}),
        },
      });

      if (
        params.status === HumanTakeoverStatus.RESOLVED ||
        params.status === HumanTakeoverStatus.CLOSED
      ) {
        await tx.shipmentTimeline.create({
          data: {
            brandId: existing.brandId,
            shipmentId: existing.shipmentId,
            conversationId: existing.conversationId,
            eventType: "HUMAN_TAKEOVER_RESOLVED",
            description: `Human takeover marked ${params.status}. AI remains paused until explicit resume.`,
            actorType: TimelineActorType.HUMAN_OPERATOR,
            actorId: params.operatorRef ?? existing.operatorRef ?? null,
            metadata: sanitizeMetadata({
              takeoverId: existing.id,
              status: params.status,
            }) as Prisma.InputJsonValue,
          },
        });
      }

      return updated;
    });
  }

  async resumeConversationAutomation(params: {
    brandId: string;
    conversationId: string;
    actorId: string;
  }): Promise<{ conversationStatus: ConversationStatus; isAiPaused: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const conv = await tx.conversation.findFirst({
        where: { id: params.conversationId, brandId: params.brandId },
      });
      if (!conv) {
        throw new AppError("Conversation not found.", 404, "CONVERSATION_NOT_FOUND");
      }

      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          isAiPaused: false,
          status: ConversationStatus.AWAITING_CUSTOMER,
          currentState: "COLLECTING_INFO",
        },
      });

      await tx.shipmentTimeline.create({
        data: {
          brandId: conv.brandId,
          shipmentId: conv.shipmentId,
          ndrEventId: conv.ndrEventId,
          conversationId: conv.id,
          eventType: "AUTOMATION_RESUMED",
          description: "Automation explicitly resumed by operations.",
          actorType: TimelineActorType.HUMAN_OPERATOR,
          actorId: params.actorId,
        },
      });

      return {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        isAiPaused: false,
      };
    });
  }
}

export class HumanTakeoverService {
  constructor(private readonly repository: HumanTakeoverRepository) {}

  async requestTakeover(
    input: RequestTakeoverInput
  ): Promise<{ takeover: HumanTakeoverRecord; created: boolean }> {
    const existing = await this.repository.findActiveByConversation(
      input.brandId,
      input.conversationId
    );
    if (existing) {
      return { takeover: existing, created: false };
    }

    const takeover = await this.repository.createTakeoverAndPauseAi(input);
    logger.info(
      {
        brandId: input.brandId,
        shipmentId: input.shipmentId,
        conversationId: input.conversationId,
        takeoverId: takeover.id,
        status: takeover.status,
      },
      "human_takeover_requested"
    );
    return { takeover, created: true };
  }

  async assignTakeover(params: {
    brandId: string;
    takeoverId: string;
    operatorRef: string;
  }): Promise<HumanTakeoverRecord> {
    const existing = await this.repository.findById(params.brandId, params.takeoverId);
    if (!existing) {
      throw new AppError("Human takeover record not found.", 404, "TAKEOVER_NOT_FOUND");
    }
    if (!ACTIVE_TAKEOVER_STATUSES.includes(existing.status)) {
      throw new AppError(
        `Cannot assign takeover in status ${existing.status}.`,
        409,
        "INVALID_TAKEOVER_STATE"
      );
    }

    return this.repository.updateTakeoverStatus({
      brandId: params.brandId,
      takeoverId: params.takeoverId,
      status: HumanTakeoverStatus.IN_PROGRESS,
      operatorRef: params.operatorRef,
    });
  }

  /**
   * Resolves or closes a takeover record while keeping AI paused.
   * Automation MUST NOT resume automatically on resolution.
   */
  async resolveTakeover(params: {
    brandId: string;
    takeoverId: string;
    resolutionNotes?: string | null;
    close?: boolean;
  }): Promise<HumanTakeoverRecord> {
    const existing = await this.repository.findById(params.brandId, params.takeoverId);
    if (!existing) {
      throw new AppError("Human takeover record not found.", 404, "TAKEOVER_NOT_FOUND");
    }

    const nextStatus = params.close
      ? HumanTakeoverStatus.CLOSED
      : HumanTakeoverStatus.RESOLVED;

    const updated = await this.repository.updateTakeoverStatus({
      brandId: params.brandId,
      takeoverId: params.takeoverId,
      status: nextStatus,
      resolutionNotes: params.resolutionNotes ?? null,
      endedAt: new Date(),
    });

    logger.info(
      {
        brandId: params.brandId,
        conversationId: existing.conversationId,
        takeoverId: updated.id,
        status: updated.status,
      },
      "human_takeover_resolved"
    );

    return updated;
  }

  /**
   * Explicit backend-controlled automation resume.
   * Rejects if an active takeover still exists or if conversation is OPTED_OUT / RESOLVED / CLOSED.
   */
  async resumeAutomation(params: {
    brandId: string;
    conversationId: string;
    actorId: string;
  }): Promise<{ conversationStatus: ConversationStatus; isAiPaused: boolean }> {
    const active = await this.repository.findActiveByConversation(
      params.brandId,
      params.conversationId
    );
    if (active) {
      throw new AppError(
        "Cannot resume automation while an active human takeover exists.",
        409,
        "ACTIVE_TAKEOVER_EXISTS"
      );
    }

    const conv = await this.repository.getConversationSafetyState(
      params.brandId,
      params.conversationId
    );
    if (!conv) {
      throw new AppError("Conversation not found.", 404, "CONVERSATION_NOT_FOUND");
    }

    if (
      conv.status === ConversationStatus.OPTED_OUT ||
      conv.status === ConversationStatus.RESOLVED ||
      conv.status === ConversationStatus.CLOSED
    ) {
      throw new AppError(
        `Cannot resume automation for conversation in status ${conv.status}.`,
        409,
        "CONVERSATION_NOT_RESUMABLE"
      );
    }

    return this.repository.resumeConversationAutomation(params);
  }

  async getTakeoverState(
    brandId: string,
    conversationId: string
  ): Promise<{
    active: HumanTakeoverRecord | null;
    history: HumanTakeoverRecord[];
  }> {
    const history = await this.repository.listByConversation(brandId, conversationId);
    const active =
      history.find((item) => ACTIVE_TAKEOVER_STATUSES.includes(item.status)) ?? null;
    return { active, history };
  }
}
