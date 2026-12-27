import {
  ConversationStatus,
  JobType,
  LanguageCode,
  NdrProcessingStatus,
  NdrReasonCode,
  ShipmentStatus,
} from "@prisma/client";
import { resolveBrandAgentConfig } from "../agent";
import { type OptOutService, PolicyService } from "../safety";
import type { JobRepository } from "./jobs.repository";
import {
  type JobRecord,
  OutboundProviderError,
  type OutboundMessageProvider,
  type ReminderEligibilityResult,
  type ReminderSendContext,
} from "./jobs.types";

const ELIGIBLE_SHIPMENT_STATUSES = new Set<ShipmentStatus>([
  ShipmentStatus.ACTIVE,
  ShipmentStatus.NDR_OPEN,
]);

const ELIGIBLE_NDR_STATUSES = new Set<NdrProcessingStatus>([
  NdrProcessingStatus.PENDING,
  NdrProcessingStatus.IN_PROGRESS,
]);

export function buildReminderDedupeKey(conversationId: string): string {
  return `reminder:${conversationId}`;
}

export function buildLocalizedReminderText(
  language: LanguageCode,
  awb: string,
  reasonCode: NdrReasonCode
): string {
  const byLang: Record<LanguageCode, string> = {
    EN:
      reasonCode === NdrReasonCode.ADDRESS_ISSUE
        ? `Quick reminder regarding your order (${awb}): please share your updated address and landmark so we can assist with delivery.`
        : `Quick reminder regarding your order (${awb}): please let us know your preferred delivery option so we can assist you.`,
    HI:
      reasonCode === NdrReasonCode.ADDRESS_ISSUE
        ? `आपके ऑर्डर (${awb}) के लिए अनुस्मारक: कृपया अपना सही पता और लैंडमार्क साझा करें ताकि हम डिलीवरी में मदद कर सकें।`
        : `आपके ऑर्डर (${awb}) के लिए अनुस्मारक: कृपया अपनी पसंदीदा डिलीवरी का विकल्प बताएं ताकि हम सहायता कर सकें।`,
    HINGLISH:
      reasonCode === NdrReasonCode.ADDRESS_ISSUE
        ? `Aapke order (${awb}) ke liye ek reminder: kripya apna updated address aur landmark share karein taaki hum delivery mein help kar sakein.`
        : `Aapke order (${awb}) ke liye ek reminder: kripya apna preferred delivery option batayein taaki hum aapki help kar sakein.`,
    TA: `உங்கள் ஆர்டர் (${awb}) குறித்த நினைவூட்டல்: டெலிவரிக்கு உதவ, உங்கள் விருப்பமான விவரங்களைப் பகிரவும்.`,
  };

  return byLang[language];
}

export class ReminderService {
  private readonly policyService: PolicyService;

  constructor(
    private readonly repository: JobRepository,
    private readonly outboundProvider: OutboundMessageProvider,
    private readonly optOutService?: OptOutService,
    policyService?: PolicyService
  ) {
    this.policyService = policyService ?? new PolicyService();
  }

  async evaluateEligibility(ctx: ReminderSendContext): Promise<ReminderEligibilityResult> {
    if (ctx.isCustomerOptedOut) {
      return { eligible: false, reason: "CUSTOMER_OPTED_OUT" };
    }

    if (this.optOutService) {
      const suppressed = await this.optOutService.isSuppressed({
        brandId: ctx.brandId,
        customerId: ctx.customerId,
        phoneHash: ctx.customerPhoneHash,
        hasReliablePhoneIdentity: ctx.hasReliablePhoneIdentity,
      });
      if (suppressed) {
        return { eligible: false, reason: "CUSTOMER_OPTED_OUT" };
      }
    }

    if (!ctx.hasReliablePhoneIdentity) {
      // Fail safely: do not dispatch automated reminder without verified phone identity
      return { eligible: false, reason: "MISSING_PHONE_IDENTITY" };
    }

    if (ctx.hasActiveTakeover || ctx.isAiPaused) {
      return { eligible: false, reason: "HUMAN_TAKEOVER_ACTIVE" };
    }

    if (ctx.conversationStatus !== ConversationStatus.AWAITING_CUSTOMER) {
      return { eligible: false, reason: `CONVERSATION_${ctx.conversationStatus}` };
    }

    if (ctx.hasCustomerReplyAfterOutreach) {
      return { eligible: false, reason: "CUSTOMER_ALREADY_REPLIED" };
    }

    if (!ELIGIBLE_SHIPMENT_STATUSES.has(ctx.shipmentStatus)) {
      return { eligible: false, reason: `SHIPMENT_${ctx.shipmentStatus}` };
    }

    if (!ELIGIBLE_NDR_STATUSES.has(ctx.ndrProcessingStatus)) {
      return { eligible: false, reason: `NDR_${ctx.ndrProcessingStatus}` };
    }

    const brandConfig = resolveBrandAgentConfig(ctx.brandId, ctx.brandConfig);
    if (brandConfig.maxReminders < 1) {
      return { eligible: false, reason: "BRAND_REMINDERS_DISABLED" };
    }

    if (ctx.reminderCount >= 1) {
      return { eligible: false, reason: "MAX_ONE_REMINDER_REACHED" };
    }

    return { eligible: true };
  }

  async scheduleReminderForConversation(params: {
    conversationId: string;
    delayMinutes: number;
    now?: Date;
  }): Promise<{ scheduled: boolean; created: boolean; reason?: string; job?: JobRecord }> {
    const ctx = await this.repository.loadReminderContext(params.conversationId);
    if (!ctx) {
      return { scheduled: false, created: false, reason: "CONVERSATION_NOT_FOUND" };
    }

    const eligibility = await this.evaluateEligibility(ctx);
    if (!eligibility.eligible) {
      return { scheduled: false, created: false, reason: eligibility.reason };
    }

    const now = params.now ?? new Date();
    const scheduledFor = new Date(now.getTime() + params.delayMinutes * 60_000);
    const { job, created } = await this.repository.scheduleJob({
      conversationId: params.conversationId,
      jobType: JobType.NDR_REMINDER,
      dedupeKey: buildReminderDedupeKey(params.conversationId),
      scheduledFor,
      maxAttempts: 3,
      metadata: {
        brandId: ctx.brandId,
        shipmentId: ctx.shipmentId,
        ndrEventId: ctx.ndrEventId,
      },
    });

    return { scheduled: true, created, job };
  }

  async processReminderJob(
    job: JobRecord,
    claimToken: string
  ): Promise<{
    outcome: "SENT" | "SUPPRESSED" | "STALE_WORKER" | "RECONCILED";
    reason?: string;
  }> {
    const ctx = await this.repository.loadReminderContext(job.conversationId);
    if (!ctx) {
      await this.repository.cancelJob(job.id, claimToken, "CONVERSATION_NOT_FOUND");
      return { outcome: "SUPPRESSED", reason: "CONVERSATION_NOT_FOUND" };
    }

    // Immediate pre-dispatch eligibility & opt-out check
    const eligibility = await this.evaluateEligibility(ctx);
    if (!eligibility.eligible) {
      const reason = eligibility.reason ?? "INELIGIBLE";
      const cancelled = await this.repository.cancelJob(job.id, claimToken, reason);
      if (!cancelled) {
        return { outcome: "STALE_WORKER" };
      }
      await this.repository.recordReminderSuppressed({
        brandId: ctx.brandId,
        shipmentId: ctx.shipmentId,
        ndrEventId: ctx.ndrEventId,
        conversationId: ctx.conversationId,
        jobId: job.id,
        reason,
      });
      return { outcome: "SUPPRESSED", reason };
    }

    const brandConfig = resolveBrandAgentConfig(ctx.brandId, ctx.brandConfig);
    const language =
      ctx.detectedLanguage && brandConfig.supportedLanguages.includes(ctx.detectedLanguage)
        ? ctx.detectedLanguage
        : brandConfig.supportedLanguages[0] ?? LanguageCode.EN;

    const rawText = buildLocalizedReminderText(language, ctx.awb, ctx.ndrReasonCode);
    const safe = this.policyService.enforceSafeCustomerResponse({
      candidateText: rawText,
      language,
    });

    // Crash recovery: if provider already accepted this reminder before crash,
    // do NOT re-call the provider. Complete and record idempotently.
    if (job.providerMessageRef) {
      const completed = await this.repository.completeJob(
        job.id,
        claimToken,
        job.providerMessageRef
      );
      if (!completed) {
        return { outcome: "STALE_WORKER" };
      }
      await this.repository.recordReminderSent({
        brandId: ctx.brandId,
        shipmentId: ctx.shipmentId,
        ndrEventId: ctx.ndrEventId,
        conversationId: ctx.conversationId,
        jobId: job.id,
        content: safe.text,
        language,
        providerMessageRef: job.providerMessageRef,
      });
      return { outcome: "RECONCILED" };
    }

    // Re-check opt-out immediately prior to network dispatch to minimize race window
    if (this.optOutService) {
      const optedOutNow = await this.optOutService.isSuppressed({
        brandId: ctx.brandId,
        customerId: ctx.customerId,
        phoneHash: ctx.customerPhoneHash,
        hasReliablePhoneIdentity: ctx.hasReliablePhoneIdentity,
      });
      if (optedOutNow) {
        const cancelled = await this.repository.cancelJob(
          job.id,
          claimToken,
          "CUSTOMER_OPTED_OUT"
        );
        if (!cancelled) {
          return { outcome: "STALE_WORKER" };
        }
        await this.repository.recordReminderSuppressed({
          brandId: ctx.brandId,
          shipmentId: ctx.shipmentId,
          ndrEventId: ctx.ndrEventId,
          conversationId: ctx.conversationId,
          jobId: job.id,
          reason: "CUSTOMER_OPTED_OUT",
        });
        return { outcome: "SUPPRESSED", reason: "CUSTOMER_OPTED_OUT" };
      }
    }

    const sendResult = await this.outboundProvider.sendMessage({
      brandId: ctx.brandId,
      conversationId: ctx.conversationId,
      customerId: ctx.customerId,
      content: safe.text,
      language,
      idempotencyKey: job.dedupeKey,
    });

    // Save provider ref first, then complete under claimToken ownership
    await this.repository.saveProviderRef(job.id, claimToken, sendResult.providerMessageRef);
    const completed = await this.repository.completeJob(
      job.id,
      claimToken,
      sendResult.providerMessageRef
    );
    if (!completed) {
      return { outcome: "STALE_WORKER" };
    }

    await this.repository.recordReminderSent({
      brandId: ctx.brandId,
      shipmentId: ctx.shipmentId,
      ndrEventId: ctx.ndrEventId,
      conversationId: ctx.conversationId,
      jobId: job.id,
      content: safe.text,
      language,
      providerMessageRef: sendResult.providerMessageRef,
    });

    return { outcome: "SENT" };
  }
}

export function isRetryableJobError(error: unknown): {
  retryable: boolean;
  errorCode: string;
} {
  if (error instanceof OutboundProviderError) {
    // Never blindly retry ambiguous provider timeout unless provider guarantees idempotency;
    // OutboundProviderError marks outcomeUnknown if uncertain.
    return {
      retryable: error.retryable && !error.outcomeUnknown,
      errorCode: error.code,
    };
  }
  return {
    retryable: true,
    errorCode: "WORKER_TRANSIENT_ERROR",
  };
}
