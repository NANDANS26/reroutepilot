import {
  ConversationChannel,
  ConversationStatus,
  DeliverySlot,
  LanguageCode,
  MessageDeliveryStatus,
  MessageSenderType,
  NdrProcessingStatus,
  PaymentMode,
  Prisma,
  PrismaClient,
  ResolutionOutcome,
  ShipmentStatus,
  TimelineActorType,
} from "@prisma/client";
import { resolveBrandAgentConfig } from "../agent";
import { sanitizeMetadata, type OptOutIdentity } from "../safety";
import type {
  WorkflowConversationBundle,
  WorkflowStartInput,
  WorkflowState,
} from "./workflow.types";

export interface AppendMessageInput {
  conversationId: string;
  senderType: MessageSenderType;
  content: string;
  language: LanguageCode | null;
  deliveryStatus?: MessageDeliveryStatus;
  providerMessageRef?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface UpdateWorkflowPersistenceInput {
  conversationId: string;
  brandId: string;
  shipmentId: string;
  ndrEventId: string;
  conversationStatus: ConversationStatus;
  workflowState: WorkflowState;
  currentIntent?: string | null;
  detectedLanguage?: LanguageCode | null;
  resolvedAt?: Date | null;
  statePatch: {
    outcome?: ResolutionOutcome | null;
    requestedDateIst?: Date | null;
    requestedSlot?: DeliverySlot | null;
    correctedAddressLine1?: string | null;
    correctedLandmark?: string | null;
    correctedCity?: string | null;
    correctedPincode?: string | null;
    paymentPreference?: PaymentMode | null;
    isConfirmedByCustomer?: boolean;
    confirmedAt?: Date | null;
    resolvedAt?: Date | null;
  };
  shipmentPatch?: {
    status?: ShipmentStatus;
    paymentMode?: PaymentMode;
    addressLine1?: string;
    landmark?: string | null;
    city?: string;
    pincode?: string;
  };
  ndrProcessingStatus?: NdrProcessingStatus;
  timelineEvents?: Array<{
    eventType: string;
    description: string;
    actorType: TimelineActorType;
    actorId?: string | null;
    operationId?: string | null;
    metadata?: Record<string, unknown> | null;
  }>;
}

export interface WorkflowRepository {
  lookupCustomerOptOutIdentity(brandId: string, shipmentId: string): Promise<OptOutIdentity | null>;
  createConversation(input: WorkflowStartInput): Promise<WorkflowConversationBundle>;
  loadConversationBundle(conversationId: string): Promise<WorkflowConversationBundle | null>;
  findMessageByProviderRef(providerMessageRef: string): Promise<{
    conversationId: string;
    replyAfterCustomer?: string | null;
  } | null>;
  appendMessage(input: AppendMessageInput): Promise<{ id: string; sequenceNo: number }>;
  saveWorkflowUpdate(input: UpdateWorkflowPersistenceInput): Promise<void>;
}

function isUniqueError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
  );
}

export class PrismaWorkflowRepository implements WorkflowRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async lookupCustomerOptOutIdentity(
    brandId: string,
    shipmentId: string
  ): Promise<OptOutIdentity | null> {
    const shipment = await this.prisma.shipment.findFirst({
      where: { id: shipmentId, brandId },
      include: {
        customer: {
          select: { id: true, phoneHash: true, phoneLast4: true },
        },
      },
    });
    if (!shipment) {
      return null;
    }
    return {
      brandId,
      customerId: shipment.customer.id,
      phoneHash: shipment.customer.phoneHash,
      hasReliablePhoneIdentity: Boolean(shipment.customer.phoneLast4),
    };
  }

  async createConversation(input: WorkflowStartInput): Promise<WorkflowConversationBundle> {
    const created = await this.prisma.$transaction(async (tx) => {
      const conv = await tx.conversation.create({
        data: {
          brandId: input.brandId,
          shipmentId: input.shipmentId,
          ndrEventId: input.ndrEventId,
          channel: input.channel ?? ConversationChannel.WEB_CHAT,
          status: ConversationStatus.OPEN,
          currentState: "NDR_RECEIVED",
          detectedLanguage: input.preferredLanguage ?? null,
        },
      });

      await tx.conversationState.create({
        data: {
          conversationId: conv.id,
        },
      });

      return conv.id;
    });

    const bundle = await this.loadConversationBundle(created);
    if (!bundle) {
      throw new Error(`Failed to reload created conversation ${created}.`);
    }
    return bundle;
  }

  async loadConversationBundle(
    conversationId: string
  ): Promise<WorkflowConversationBundle | null> {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        shipment: {
          include: {
            customer: {
              select: { id: true, phoneHash: true, phoneLast4: true },
            },
          },
        },
        ndrEvent: true,
        state: true,
        brand: {
          include: {
            configs: {
              where: { isActive: true },
              orderBy: { version: "desc" },
              take: 1,
            },
          },
        },
        messages: {
          orderBy: { sequenceNo: "desc" },
          take: 8,
        },
      },
    });

    if (!conv) {
      return null;
    }

    const activeBrandConfig = conv.brand.configs[0] ?? null;
    const brandConfig = activeBrandConfig
      ? resolveBrandAgentConfig(conv.brandId, {
          brandId: conv.brandId,
          version: activeBrandConfig.version,
          communicationTone: activeBrandConfig.communicationTone,
          supportedLanguages: activeBrandConfig.supportedLanguages,
          allowedActions: activeBrandConfig.allowedActions,
          maxReminders: activeBrandConfig.maxReminders,
        })
      : null;

    const orderedRecent = [...conv.messages]
      .reverse()
      .map((m) => ({
        senderType: m.senderType,
        content: m.content,
        language: m.language,
      }));

    return {
      brandId: conv.brandId,
      tenantKeyId: conv.shipment.tenantKeyId,
      customerId: conv.shipment.customer.id,
      customerPhoneHash: conv.shipment.customer.phoneHash,
      hasReliablePhoneIdentity: Boolean(conv.shipment.customer.phoneLast4),
      shipmentId: conv.shipmentId,
      awb: conv.shipment.awb,
      shipmentStatus: conv.shipment.status,
      paymentMode: conv.shipment.paymentMode,
      shipmentCity: conv.shipment.city,
      ndrEventId: conv.ndrEventId,
      ndrReasonCode: conv.ndrEvent.reasonCode,
      courierRemark: conv.ndrEvent.courierRemark,
      conversationId: conv.id,
      channel: conv.channel,
      conversationStatus: conv.status,
      workflowState: conv.currentState as WorkflowState,
      detectedLanguage: conv.detectedLanguage,
      isAiPaused: conv.isAiPaused,
      brandConfig,
      state: {
        outcome: conv.state?.outcome ?? null,
        requestedDateIst: conv.state?.requestedDateIst ?? null,
        requestedSlot: conv.state?.requestedSlot ?? null,
        correctedAddressLine1: conv.state?.correctedAddressLine1 ?? null,
        correctedLandmark: conv.state?.correctedLandmark ?? null,
        correctedCity: conv.state?.correctedCity ?? null,
        correctedPincode: conv.state?.correctedPincode ?? null,
        paymentPreference: conv.state?.paymentPreference ?? null,
        isConfirmedByCustomer: conv.state?.isConfirmedByCustomer ?? false,
        confirmedAt: conv.state?.confirmedAt ?? null,
        resolvedAt: conv.state?.resolvedAt ?? null,
      },
      recentMessages: orderedRecent,
    };
  }

  async findMessageByProviderRef(providerMessageRef: string): Promise<{
    conversationId: string;
    replyAfterCustomer?: string | null;
  } | null> {
    const msg = await this.prisma.message.findUnique({
      where: { providerMessageRef },
    });
    if (!msg) {
      return null;
    }

    const nextReply = await this.prisma.message.findFirst({
      where: {
        conversationId: msg.conversationId,
        sequenceNo: { gt: msg.sequenceNo },
        senderType: { in: [MessageSenderType.AI_AGENT, MessageSenderType.SYSTEM] },
      },
      orderBy: { sequenceNo: "asc" },
    });

    return {
      conversationId: msg.conversationId,
      replyAfterCustomer: nextReply?.content ?? null,
    };
  }

  async appendMessage(
    input: AppendMessageInput
  ): Promise<{ id: string; sequenceNo: number }> {
    const insertOnce = () =>
      this.prisma.$transaction(async (tx) => {
        const latest = await tx.message.findFirst({
          where: { conversationId: input.conversationId },
          orderBy: { sequenceNo: "desc" },
          select: { sequenceNo: true },
        });
        const nextSeq = (latest?.sequenceNo ?? 0) + 1;

        const created = await tx.message.create({
          data: {
            conversationId: input.conversationId,
            sequenceNo: nextSeq,
            senderType: input.senderType,
            content: input.content,
            language: input.language,
            deliveryStatus: input.deliveryStatus ?? MessageDeliveryStatus.SENT,
            providerMessageRef: input.providerMessageRef ?? null,
            metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
          },
        });

        await tx.conversation.update({
          where: { id: input.conversationId },
          data: { lastActivityAt: new Date() },
        });

        return { id: created.id, sequenceNo: created.sequenceNo };
      });

    // Retry sequence allocation once on concurrent P2002 sequence race
    try {
      return await insertOnce();
    } catch (error) {
      if (isUniqueError(error)) {
        return insertOnce();
      }
      throw error;
    }
  }

  async saveWorkflowUpdate(input: UpdateWorkflowPersistenceInput): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.conversation.update({
        where: { id: input.conversationId },
        data: {
          status: input.conversationStatus,
          currentState: input.workflowState,
          ...(input.currentIntent !== undefined ? { currentIntent: input.currentIntent } : {}),
          ...(input.detectedLanguage !== undefined
            ? { detectedLanguage: input.detectedLanguage }
            : {}),
          ...(input.resolvedAt !== undefined ? { resolvedAt: input.resolvedAt } : {}),
        },
      });

      await tx.conversationState.upsert({
        where: { conversationId: input.conversationId },
        update: { ...input.statePatch },
        create: {
          conversationId: input.conversationId,
          ...input.statePatch,
        },
      });

      if (input.shipmentPatch) {
        await tx.shipment.update({
          where: { id: input.shipmentId },
          data: input.shipmentPatch,
        });
      }

      if (input.ndrProcessingStatus) {
        await tx.ndrEvent.update({
          where: { id: input.ndrEventId },
          data: { processingStatus: input.ndrProcessingStatus },
        });
      }

      if (input.timelineEvents && input.timelineEvents.length > 0) {
        for (const ev of input.timelineEvents) {
          await tx.shipmentTimeline.create({
            data: {
              brandId: input.brandId,
              shipmentId: input.shipmentId,
              ndrEventId: input.ndrEventId,
              conversationId: input.conversationId,
              operationId: ev.operationId ?? null,
              eventType: ev.eventType,
              description: ev.description,
              actorType: ev.actorType,
              actorId: ev.actorId ?? null,
              metadata: sanitizeMetadata(ev.metadata) as Prisma.InputJsonValue | undefined,
            },
          });
        }
      }
    });
  }
}
