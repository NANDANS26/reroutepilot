import {
  ConversationStatus,
  JobStatus,
  OptOutStatus,
  PrismaClient,
  ResolutionOutcome,
  ShipmentStatus,
  TimelineActorType,
} from "@prisma/client";

/**
 * Deterministic multilingual STOP/opt-out detector.
 * Carefully avoids false positives on ordinary delivery sentences
 * (e.g., "near bus stop" or "please don't stop my delivery").
 */
const CLEAR_OPT_OUT_PATTERNS = [
  /^\s*stop\s*[.!]*\s*$/i,
  /^\s*(unsubscribe|opt[\s-]*out)\s*[.!]*\s*$/i,
  /\b(stop\s+(messaging|messages|texting|sms|whatsapp|chat|contacting)(\s+me)?)\b/i,
  /\b(do\s+not|don['’]?t)\s+(message|text|contact|sms|whatsapp)\s+me\b/i,
  /\b(unsubscribe|opt\s*out)\s+(me|from\s+(messages|updates|whatsapp|sms))\b/i,
  /\b(message|messages|sms|whatsapp)?\s*(mat\s+bhejo|band\s+karo)\b/i,
  /\b(mujhe\s+)?(message|msg)\s+mat\s+karo\b/i,
  /^\s*(स्टॉप|मैसेज\s*बंद\s*करो|मैसेज\s*मत\s*भेजो|संपर्क\s*मत\s*करो)\s*[।.!]*\s*$/i,
  /^\s*(நிறுத்து|நிறுத்துங்கள்|செய்தி\s*அனுப்பாதீர்கள்|தொடர்பு\s*கொள்ளாதீர்கள்)\s*[.!]*\s*$/i,
];

export function detectDeterministicOptOutCommand(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) {
    return false;
  }
  return CLEAR_OPT_OUT_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export interface OptOutIdentity {
  brandId: string;
  customerId?: string | null;
  phoneHash: string;
  /**
   * False when customer had no phone number and uses a per-shipment sentinel hash.
   * Missing-phone customers are never merged across shipments or globally suppressed.
   */
  hasReliablePhoneIdentity: boolean;
}

export interface OptOutRecord {
  id: string;
  brandId: string;
  customerId: string | null;
  phoneHash: string;
  status: OptOutStatus;
  source: string;
  optedOutAt: Date;
  revokedAt: Date | null;
}

export interface OptOutRepository {
  findActiveOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null>;
  upsertActiveOptOut(params: {
    brandId: string;
    customerId: string | null;
    phoneHash: string;
    source: string;
  }): Promise<OptOutRecord>;
  revokeOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null>;
  suppressCustomerConversationsAndReminders(params: {
    brandId: string;
    customerId: string | null;
    shipmentId?: string;
    ndrEventId?: string;
    conversationId?: string;
  }): Promise<{ cancelledReminders: number; suppressedConversations: number }>;
}

export class PrismaOptOutRepository implements OptOutRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findActiveOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const row = await this.prisma.customerOptOut.findUnique({
      where: {
        brandId_phoneHash: {
          brandId,
          phoneHash,
        },
      },
    });
    if (!row || row.status !== OptOutStatus.ACTIVE) {
      return null;
    }
    return row;
  }

  async upsertActiveOptOut(params: {
    brandId: string;
    customerId: string | null;
    phoneHash: string;
    source: string;
  }): Promise<OptOutRecord> {
    return this.prisma.customerOptOut.upsert({
      where: {
        brandId_phoneHash: {
          brandId: params.brandId,
          phoneHash: params.phoneHash,
        },
      },
      update: {
        status: OptOutStatus.ACTIVE,
        source: params.source,
        revokedAt: null,
      },
      create: {
        brandId: params.brandId,
        customerId: params.customerId,
        phoneHash: params.phoneHash,
        status: OptOutStatus.ACTIVE,
        source: params.source,
      },
    });
  }

  async revokeOptOut(brandId: string, phoneHash: string): Promise<OptOutRecord | null> {
    const existing = await this.prisma.customerOptOut.findUnique({
      where: {
        brandId_phoneHash: {
          brandId,
          phoneHash,
        },
      },
    });
    if (!existing) {
      return null;
    }
    return this.prisma.customerOptOut.update({
      where: { id: existing.id },
      data: {
        status: OptOutStatus.REVOKED,
        revokedAt: new Date(),
      },
    });
  }

  async suppressCustomerConversationsAndReminders(params: {
    brandId: string;
    customerId: string | null;
    shipmentId?: string;
    ndrEventId?: string;
    conversationId?: string;
  }): Promise<{ cancelledReminders: number; suppressedConversations: number }> {
    return this.prisma.$transaction(async (tx) => {
      // Find all brand-scoped conversations belonging to this customer (or specific conversation if customerId missing)
      const targetConversations = await tx.conversation.findMany({
        where: {
          brandId: params.brandId,
          ...(params.customerId
            ? { shipment: { customerId: params.customerId } }
            : params.conversationId
              ? { id: params.conversationId }
              : { id: "__none__" }),
          status: {
            notIn: [ConversationStatus.OPTED_OUT, ConversationStatus.CLOSED],
          },
        },
        select: { id: true, shipmentId: true, ndrEventId: true },
      });

      const conversationIds = targetConversations.map((c) => c.id);
      if (params.conversationId && !conversationIds.includes(params.conversationId)) {
        conversationIds.push(params.conversationId);
      }

      if (conversationIds.length === 0) {
        return { cancelledReminders: 0, suppressedConversations: 0 };
      }

      const cancelled = await tx.reminderJob.updateMany({
        where: {
          conversationId: { in: conversationIds },
          status: JobStatus.SCHEDULED,
        },
        data: {
          status: JobStatus.CANCELLED,
          cancellationReason: "CUSTOMER_OPTED_OUT",
        },
      });

      const updatedConvs = await tx.conversation.updateMany({
        where: {
          id: { in: conversationIds },
          brandId: params.brandId,
        },
        data: {
          status: ConversationStatus.OPTED_OUT,
          currentState: "OPTED_OUT",
          isAiPaused: true,
          resolvedAt: new Date(),
        },
      });

      for (const conv of targetConversations) {
        await tx.conversationState.upsert({
          where: { conversationId: conv.id },
          update: {
            outcome: ResolutionOutcome.OPTED_OUT,
            resolvedAt: new Date(),
          },
          create: {
            conversationId: conv.id,
            outcome: ResolutionOutcome.OPTED_OUT,
            resolvedAt: new Date(),
          },
        });

        await tx.shipment.update({
          where: { id: conv.shipmentId },
          data: { status: ShipmentStatus.OPTED_OUT },
        });

        await tx.shipmentTimeline.create({
          data: {
            brandId: params.brandId,
            shipmentId: conv.shipmentId,
            ndrEventId: conv.ndrEventId,
            conversationId: conv.id,
            eventType: "CUSTOMER_OPTED_OUT",
            description: "Customer opted out; automated outreach and reminders suppressed.",
            actorType: TimelineActorType.CUSTOMER,
          },
        });
      }

      return {
        cancelledReminders: cancelled.count,
        suppressedConversations: updatedConvs.count,
      };
    });
  }
}

export class OptOutService {
  constructor(private readonly repository: OptOutRepository) {}

  async isSuppressed(identity: OptOutIdentity): Promise<boolean> {
    if (!identity.phoneHash) {
      return true; // Fail safely: never send automated outreach if identity is missing
    }
    const active = await this.repository.findActiveOptOut(
      identity.brandId,
      identity.phoneHash
    );
    return Boolean(active);
  }

  async enforceOptOut(params: {
    identity: OptOutIdentity;
    source: string;
    shipmentId?: string;
    ndrEventId?: string;
    conversationId?: string;
  }): Promise<{
    record: OptOutRecord;
    cancelledReminders: number;
    suppressedConversations: number;
  }> {
    const record = await this.repository.upsertActiveOptOut({
      brandId: params.identity.brandId,
      customerId: params.identity.customerId ?? null,
      phoneHash: params.identity.phoneHash,
      source: params.source,
    });

    const suppressed = await this.repository.suppressCustomerConversationsAndReminders({
      brandId: params.identity.brandId,
      customerId: params.identity.hasReliablePhoneIdentity
        ? (params.identity.customerId ?? null)
        : null,
      shipmentId: params.shipmentId,
      ndrEventId: params.ndrEventId,
      conversationId: params.conversationId,
    });

    return {
      record,
      ...suppressed,
    };
  }

  /**
   * Explicit re-subscription only. Never called from ordinary conversation turns.
   */
  async explicitResubscribe(identity: OptOutIdentity): Promise<OptOutRecord | null> {
    if (!identity.hasReliablePhoneIdentity) {
      throw new Error("Cannot re-subscribe without verified customer phone identity.");
    }
    return this.repository.revokeOptOut(identity.brandId, identity.phoneHash);
  }
}
