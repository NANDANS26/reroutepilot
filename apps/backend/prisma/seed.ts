import {
  ConversationChannel,
  ConversationStatus,
  DeliverySlot,
  LanguageCode,
  MessageDeliveryStatus,
  MessageSenderType,
  NdrProcessingStatus,
  NdrReasonCode,
  PaymentMode,
  PrismaClient,
  ResolutionOutcome,
  ShipmentOperationType,
  ShipmentStatus,
  TimelineActorType,
} from "@prisma/client";
import { computePhoneHash } from "../src/shared/phoneHash";

/**
 * Deterministic, idempotent development seed using clearly synthetic data.
 * Does NOT contain real customer PII, real API keys, or pilot-pack records.
 *
 * Requires DATABASE_URL and PHONE_HASH_SECRET in environment.
 * Run with:
 *   npm run db:seed
 */

const prisma = new PrismaClient();

function getRequiredPhoneHashSecret(): string {
  const secret = process.env.PHONE_HASH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error(
      "PHONE_HASH_SECRET must be set (minimum 16 characters) before running the seed script."
    );
  }
  return secret;
}

async function main(): Promise<void> {
  const phoneHashSecret = getRequiredPhoneHashSecret();
  const brandCode = "demo-apparel";
  const tenantKeyId = "sandbox-tenant-demo";

  // 1. Brand
  const brand = await prisma.brand.upsert({
    where: { code: brandCode },
    update: { name: "Demo Apparel Co.", isActive: true },
    create: {
      code: brandCode,
      name: "Demo Apparel Co.",
      isActive: true,
    },
  });

  // 2. Versioned Brand Config
  await prisma.brandConfig.upsert({
    where: {
      brandId_version: {
        brandId: brand.id,
        version: 1,
      },
    },
    update: { isActive: true },
    create: {
      brandId: brand.id,
      version: 1,
      communicationTone: "helpful_concise",
      supportedLanguages: [
        LanguageCode.EN,
        LanguageCode.HI,
        LanguageCode.HINGLISH,
        LanguageCode.TA,
      ],
      allowedActions: [
        ShipmentOperationType.SCHEDULE_REATTEMPT,
        ShipmentOperationType.UPDATE_ADDRESS,
        ShipmentOperationType.SWITCH_PAYMENT_MODE,
        ShipmentOperationType.CONFIRM_RTO,
        ShipmentOperationType.OPT_OUT,
      ],
      maxReminders: 1,
      isActive: true,
    },
  });

  // 3. Synthetic Customer (no real PII; keyed HMAC-SHA256 hash)
  const syntheticPhone = "0000000101";
  const phoneHash = computePhoneHash(syntheticPhone, phoneHashSecret);
  const customer = await prisma.customer.upsert({
    where: {
      brandId_phoneHash: {
        brandId: brand.id,
        phoneHash,
      },
    },
    update: { displayName: "Synthetic Customer A" },
    create: {
      brandId: brand.id,
      externalCustomerRef: "SYN-CUST-001",
      displayName: "Synthetic Customer A",
      phoneHash,
      phoneLast4: "0101",
      phone: null, // Intentionally omitted from seed data
      preferredLanguage: LanguageCode.EN,
    },
  });

  // 4. Synthetic Shipment
  const shipment = await prisma.shipment.upsert({
    where: {
      tenantKeyId_awb: {
        tenantKeyId,
        awb: "SYN-AWB-0001",
      },
    },
    update: {},
    create: {
      tenantKeyId,
      brandId: brand.id,
      customerId: customer.id,
      externalShipmentId: "SYN-SHIP-0001",
      awb: "SYN-AWB-0001",
      paymentMode: PaymentMode.COD,
      codAmount: "1299.00",
      status: ShipmentStatus.NDR_OPEN,
      addressLine1: "Unit 101, Example Residency, Demo Layout",
      landmark: "Example Park Gate",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      itemsSummary: [{ sku: "SYN-SKU-01", name: "Cotton T-Shirt (Sample)", qty: 1 }],
    },
  });

  // 5. Synthetic NDR Event
  const ndrEvent = await prisma.ndrEvent.upsert({
    where: {
      tenantKeyId_externalNdrId: {
        tenantKeyId,
        externalNdrId: "SYN-NDR-0001",
      },
    },
    update: {},
    create: {
      tenantKeyId,
      brandId: brand.id,
      shipmentId: shipment.id,
      externalNdrId: "SYN-NDR-0001",
      reasonCode: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
      rawReasonCode: "CUSTOMER_NOT_REACHABLE",
      courierRemark: "No answer at door (synthetic sample)",
      attemptNo: 1,
      attemptedAt: new Date("2026-12-22T06:30:00.000Z"),
      processingStatus: NdrProcessingStatus.IN_PROGRESS,
      sourceMetadata: { seeded: true },
    },
  });

  // 6. Synthetic Conversation (idempotent lookup by deterministic ID or existing record)
  let conversation = await prisma.conversation.findFirst({
    where: {
      ndrEventId: ndrEvent.id,
      channel: ConversationChannel.WEB_CHAT,
    },
  });

  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        brandId: brand.id,
        shipmentId: shipment.id,
        ndrEventId: ndrEvent.id,
        channel: ConversationChannel.WEB_CHAT,
        status: ConversationStatus.AWAITING_CONFIRMATION,
        currentState: "CONFIRMING_REATTEMPT",
        currentIntent: "REQUEST_REATTEMPT",
        detectedLanguage: LanguageCode.EN,
        isAiPaused: false,
        reminderCount: 0,
      },
    });
  }

  // 7. Synthetic Messages (unique on conversationId + sequenceNo)
  await prisma.message.upsert({
    where: {
      conversationId_sequenceNo: {
        conversationId: conversation.id,
        sequenceNo: 1,
      },
    },
    update: {},
    create: {
      conversationId: conversation.id,
      sequenceNo: 1,
      senderType: MessageSenderType.AI_AGENT,
      content: "We could not complete your delivery today. Would you like to schedule a reattempt?",
      language: LanguageCode.EN,
      deliveryStatus: MessageDeliveryStatus.SENT,
      metadata: { seeded: true },
    },
  });

  await prisma.message.upsert({
    where: {
      conversationId_sequenceNo: {
        conversationId: conversation.id,
        sequenceNo: 2,
      },
    },
    update: {},
    create: {
      conversationId: conversation.id,
      sequenceNo: 2,
      senderType: MessageSenderType.CUSTOMER,
      content: "Please deliver tomorrow evening.",
      language: LanguageCode.EN,
      deliveryStatus: MessageDeliveryStatus.DELIVERED,
      metadata: { seeded: true },
    },
  });

  // 8. Structured Conversation State
  await prisma.conversationState.upsert({
    where: { conversationId: conversation.id },
    update: {},
    create: {
      conversationId: conversation.id,
      outcome: ResolutionOutcome.REATTEMPT_SCHEDULED,
      requestedDateIst: new Date("2026-12-23T00:00:00.000Z"),
      requestedSlot: DeliverySlot.EVENING,
      isConfirmedByCustomer: false,
    },
  });

  // 9. Idempotent Timeline Entry (only insert once if no seeded entry exists)
  const existingTimeline = await prisma.shipmentTimeline.findFirst({
    where: {
      shipmentId: shipment.id,
      eventType: "NDR_RECEIVED",
    },
  });

  if (!existingTimeline) {
    await prisma.shipmentTimeline.create({
      data: {
        brandId: brand.id,
        shipmentId: shipment.id,
        ndrEventId: ndrEvent.id,
        conversationId: conversation.id,
        eventType: "NDR_RECEIVED",
        description: "Synthetic NDR event recorded during development seed.",
        actorType: TimelineActorType.SYSTEM,
        actorId: "seed-script",
        metadata: { seeded: true },
      },
    });
  }

  console.warn(
    JSON.stringify({
      seeded: true,
      brandCode: brand.code,
      awb: shipment.awb,
      externalNdrId: ndrEvent.externalNdrId,
      conversationId: conversation.id,
    })
  );
}

main()
  .catch((error: unknown) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
