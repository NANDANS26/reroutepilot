import {
  ConversationStatus,
  DeliverySlot,
  LanguageCode,
  MessageSenderType,
  NdrProcessingStatus,
  NdrReasonCode,
  OperationStatus,
  PaymentMode,
  RecoveryActionCode,
  ResolutionOutcome,
  ShipmentOperationType,
  ShipmentStatus,
  TimelineActorType,
} from "@prisma/client";
import {
  type AgentOrchestrator,
  resolveBrandAgentConfig,
  type AgentStructuredOutput,
} from "../agent";
import type { DecisionShadowService } from "../intelligence";
import {
  type JobRepository,
  type ReminderService,
} from "../jobs";
import {
  detectDeterministicOptOutCommand,
  type OptOutService,
  PolicyService,
  toPolicyStage,
} from "../safety";
import type { HumanTakeoverService } from "../takeover";
import {
  generateIdempotencyKey,
  type TmsClient,
  type TmsIdempotencyService,
  type TmsReconciliationService,
  type TmsTenantCredentials,
} from "../tms";
import { validateAddressAndServiceability } from "./validators/address.validator";
import {
  getIstDateString,
  validateDeliverySlot,
  validateReattemptDate,
} from "./validators/reattempt.validator";
import type { WorkflowRepository } from "./workflow.repository";
import {
  buildActionDisallowedResponse,
  buildAddressConfirmationPrompt,
  buildCancelledResponse,
  buildInitialOutreachMessage,
  buildOperationFailedResponse,
  buildOperationUnknownResponse,
  buildPrepaidConfirmationPrompt,
  buildReattemptConfirmationPrompt,
  buildRtoConfirmationPrompt,
  buildValidationErrorMessage,
} from "./workflow.responses";
import type {
  WorkflowConversationBundle,
  WorkflowMessageInput,
  WorkflowStartInput,
  WorkflowState,
  WorkflowTurnResult,
} from "./workflow.types";

const TERMINAL_WORKFLOW_STATES = new Set<WorkflowState>([
  "COMPLETED",
  "OPTED_OUT",
  "ESCALATED",
  "CANCELLED",
  "TMS_UNKNOWN",
]);

function formatPgDateAsIso(date: Date | null): string | null {
  if (!date) return null;
  return date.toISOString().slice(0, 10);
}

function toTmsSlot(slot: DeliverySlot): "morning" | "afternoon" | "evening" {
  switch (slot) {
    case DeliverySlot.MORNING:
      return "morning";
    case DeliverySlot.AFTERNOON:
      return "afternoon";
    case DeliverySlot.EVENING:
      return "evening";
  }
}

function isAwaitingConfirmationPositive(
  bundle: WorkflowConversationBundle,
  decision: AgentStructuredOutput,
  customerMessage: string
): boolean {
  if (bundle.workflowState !== "AWAITING_CONFIRMATION") return false;
  if (
    decision.intent === "CONFIRMATION" ||
    decision.extractedEntities.customerConfirmation === "POSITIVE"
  ) {
    return true;
  }
  // Fallback when LLM returns CLARIFICATION_REQUIRED/UNKNOWN on an unambiguous confirmation phrase
  if (decision.intent !== "CLARIFICATION_REQUIRED" && decision.intent !== "UNKNOWN") {
    return false;
  }
  const norm = customerMessage.trim().toLowerCase().replace(/[.!?]+$/g, "");
  return /^(yes\s*,?\s*confirm(ed)?|confirm(ed)?|haan\s*,?\s*confirm(ed)?|yes|ok|okay|sure|haan|ji|ஆம்|சரி)$/.test(
    norm
  );
}

export class NdrRescueWorkflowEngine {
  private readonly policyService: PolicyService;
  private readonly optOutService?: OptOutService;
  private readonly reminderService?: ReminderService;
  private readonly jobRepository?: JobRepository;
  private readonly takeoverService?: HumanTakeoverService;
  private readonly shadowService?: DecisionShadowService;
  private readonly reminderDelayMinutes: number;

  constructor(
    private readonly repository: WorkflowRepository,
    private readonly orchestrator: AgentOrchestrator,
    private readonly tmsClient: TmsClient,
    private readonly idempotencyService: TmsIdempotencyService,
    private readonly reconciliationService: TmsReconciliationService,
    options: {
      policyService?: PolicyService;
      optOutService?: OptOutService;
      reminderService?: ReminderService;
      jobRepository?: JobRepository;
      takeoverService?: HumanTakeoverService;
      shadowService?: DecisionShadowService;
      reminderDelayMinutes?: number;
    } = {}
  ) {
    this.policyService = options.policyService ?? new PolicyService();
    this.optOutService = options.optOutService;
    this.reminderService = options.reminderService;
    this.jobRepository = options.jobRepository;
    this.takeoverService = options.takeoverService;
    this.shadowService = options.shadowService;
    this.reminderDelayMinutes = options.reminderDelayMinutes ?? 30;
  }

  async startConversation(input: WorkflowStartInput): Promise<WorkflowTurnResult> {
    if (this.optOutService) {
      const identity = await this.repository.lookupCustomerOptOutIdentity(
        input.brandId,
        input.shipmentId
      );
      if (!identity || (await this.optOutService.isSuppressed(identity))) {
        return {
          conversationId: "",
          workflowState: "OPTED_OUT",
          conversationStatus: ConversationStatus.OPTED_OUT,
          language: input.preferredLanguage ?? LanguageCode.EN,
          responseText: "",
          duplicateMessageSkipped: false,
          suppressed: true,
          timelineEventsRecorded: [],
        };
      }
    }

    const bundle = await this.repository.createConversation(input);
    const brandConfig = resolveBrandAgentConfig(bundle.brandId, bundle.brandConfig);
    const language =
      input.preferredLanguage && brandConfig.supportedLanguages.includes(input.preferredLanguage)
        ? input.preferredLanguage
        : brandConfig.supportedLanguages[0] ?? LanguageCode.EN;

    const initialMessage = buildInitialOutreachMessage(
      language,
      bundle.ndrReasonCode,
      bundle.awb
    );

    await this.repository.appendMessage({
      conversationId: bundle.conversationId,
      senderType: MessageSenderType.AI_AGENT,
      content: initialMessage,
      language,
    });

    await this.repository.saveWorkflowUpdate({
      conversationId: bundle.conversationId,
      brandId: bundle.brandId,
      shipmentId: bundle.shipmentId,
      ndrEventId: bundle.ndrEventId,
      conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
      workflowState: "COLLECTING_INFO",
      detectedLanguage: language,
      ndrProcessingStatus: NdrProcessingStatus.IN_PROGRESS,
      statePatch: {},
      timelineEvents: [
        {
          eventType: "CONVERSATION_STARTED",
          description: `Rescue conversation started for NDR (${bundle.ndrReasonCode}).`,
          actorType: TimelineActorType.SYSTEM,
          metadata: { reasonCode: bundle.ndrReasonCode, language },
        },
      ],
    });

    if (this.reminderService) {
      await this.reminderService.scheduleReminderForConversation({
        conversationId: bundle.conversationId,
        delayMinutes: this.reminderDelayMinutes,
      });
    }

    if (this.shadowService) {
      try {
        const brandConfig = resolveBrandAgentConfig(bundle.brandId, bundle.brandConfig);
        const authoritativeAction =
          bundle.ndrReasonCode === NdrReasonCode.ADDRESS_ISSUE
            ? "REQUEST_ADDRESS_CONFIRMATION"
            : bundle.ndrReasonCode === NdrReasonCode.COD_NOT_READY
              ? "REQUEST_PREPAID_CONFIRMATION"
              : bundle.ndrReasonCode === NdrReasonCode.CUSTOMER_REFUSED
                ? "HUMAN_REVIEW"
                : "OFFER_REATTEMPT";
        await this.shadowService.evaluateAndLogShadowDecision({
          brandId: bundle.brandId,
          shipmentId: bundle.shipmentId,
          ndrEventId: bundle.ndrEventId,
          conversationId: bundle.conversationId,
          policyInput: {
            reasonCode: bundle.ndrReasonCode,
            paymentMode: bundle.paymentMode,
            attemptNo: 1,
            optedOut: false,
            allowedTmsOperations: brandConfig.allowedActions,
          },
          context: {
            context_version: "v1",
            brand_id: bundle.brandId,
            ndr_reason: bundle.ndrReasonCode,
            payment_mode: bundle.paymentMode,
            attempt_no: 1,
            customer_engaged: false,
            pincode_prefix2: "00",
            city: bundle.shipmentCity,
            hour_ist: 12,
            dow_ist: 1,
            previous_actions: [],
            verified_delivered_history_count: 0,
            verified_rto_history_count: 0,
          },
          authoritativeAction,
          selectionReason: "deterministic_ndr_reason_start",
        });
      } catch {
        // Shadow mode must never block or fail the authoritative workflow.
      }
    }

    return {
      conversationId: bundle.conversationId,
      workflowState: "COLLECTING_INFO",
      conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
      language,
      responseText: initialMessage,
      duplicateMessageSkipped: false,
      timelineEventsRecorded: ["CONVERSATION_STARTED"],
    };
  }

  async handleCustomerMessage(input: WorkflowMessageInput): Promise<WorkflowTurnResult> {
    // 1. Duplicate incoming message guard (providerMessageRef)
    if (input.providerMessageRef) {
      const existingMsg = await this.repository.findMessageByProviderRef(
        input.providerMessageRef
      );
      if (existingMsg) {
        const existingBundle = await this.repository.loadConversationBundle(
          existingMsg.conversationId
        );
        if (existingBundle) {
          return {
            conversationId: existingBundle.conversationId,
            workflowState: existingBundle.workflowState,
            conversationStatus: existingBundle.conversationStatus,
            language: existingBundle.detectedLanguage ?? LanguageCode.EN,
            responseText:
              existingMsg.replyAfterCustomer ??
              buildOperationUnknownResponse(existingBundle.detectedLanguage ?? LanguageCode.EN),
            duplicateMessageSkipped: true,
            timelineEventsRecorded: [],
          };
        }
      }
    }

    const bundle = await this.repository.loadConversationBundle(input.conversationId);
    if (!bundle) {
      throw new Error(`Conversation ${input.conversationId} not found.`);
    }

    const languageFallback = bundle.detectedLanguage ?? LanguageCode.EN;

    // 2. Persist incoming customer message immediately & invalidate any scheduled reminders
    await this.repository.appendMessage({
      conversationId: bundle.conversationId,
      senderType: MessageSenderType.CUSTOMER,
      content: input.customerMessage,
      language: bundle.detectedLanguage,
      providerMessageRef: input.providerMessageRef ?? null,
    });

    if (this.jobRepository) {
      await this.jobRepository.cancelScheduledJobsForConversation(
        bundle.conversationId,
        "CUSTOMER_REPLIED"
      );
    }

    // 3. Hard opt-out suppression check (never reactivate on ordinary messages)
    if (bundle.workflowState === "OPTED_OUT") {
      return {
        conversationId: bundle.conversationId,
        workflowState: "OPTED_OUT",
        conversationStatus: ConversationStatus.OPTED_OUT,
        language: languageFallback,
        responseText: "",
        duplicateMessageSkipped: false,
        suppressed: true,
        timelineEventsRecorded: [],
      };
    }

    if (this.optOutService) {
      const suppressed = await this.optOutService.isSuppressed({
        brandId: bundle.brandId,
        customerId: bundle.customerId,
        phoneHash: bundle.customerPhoneHash,
        hasReliablePhoneIdentity: bundle.hasReliablePhoneIdentity,
      });
      if (suppressed) {
        return {
          conversationId: bundle.conversationId,
          workflowState: "OPTED_OUT",
          conversationStatus: ConversationStatus.OPTED_OUT,
          language: languageFallback,
          responseText: "",
          duplicateMessageSkipped: false,
          suppressed: true,
          timelineEventsRecorded: [],
        };
      }
    }

    // 4. Deterministic STOP/opt-out command BEFORE calling LLM
    if (detectDeterministicOptOutCommand(input.customerMessage)) {
      return this.executeOptOutEnforcement(bundle, languageFallback, "CUSTOMER_STOP", input);
    }

    // 5. Guard against paused AI (human takeover) or terminal/pending-unknown workflows
    if (bundle.isAiPaused || TERMINAL_WORKFLOW_STATES.has(bundle.workflowState)) {
      if (bundle.isAiPaused || bundle.conversationStatus === ConversationStatus.HUMAN_TAKEOVER) {
        return {
          conversationId: bundle.conversationId,
          workflowState: bundle.workflowState,
          conversationStatus: bundle.conversationStatus,
          language: languageFallback,
          responseText: "",
          duplicateMessageSkipped: false,
          suppressed: true,
          timelineEventsRecorded: [],
        };
      }
      const reply =
        bundle.workflowState === "TMS_UNKNOWN"
          ? buildOperationUnknownResponse(languageFallback)
          : buildOperationFailedResponse(languageFallback);

      return {
        conversationId: bundle.conversationId,
        workflowState: bundle.workflowState,
        conversationStatus: bundle.conversationStatus,
        language: languageFallback,
        responseText: reply,
        duplicateMessageSkipped: false,
        timelineEventsRecorded: [],
      };
    }

    // 4. Interpret message using Phase 05 AgentOrchestrator (never executes TMS/DB directly)
    const brandConfig = resolveBrandAgentConfig(bundle.brandId, bundle.brandConfig);
    const agentResult = await this.orchestrator.processCustomerMessage({
      context: {
        brandId: bundle.brandId,
        conversationId: bundle.conversationId,
        conversationStatus: bundle.conversationStatus,
        currentState: bundle.workflowState,
        ndrReasonCode: bundle.ndrReasonCode,
        courierRemark: bundle.courierRemark,
        shipmentStatus: bundle.shipmentStatus,
        paymentMode: bundle.paymentMode,
        city: bundle.shipmentCity,
        detectedLanguage: bundle.detectedLanguage,
        pendingQuestion: null,
        confirmedState: {
          requestedDateIso: formatPgDateAsIso(bundle.state.requestedDateIst),
          requestedSlot: bundle.state.requestedSlot,
          addressLine1: bundle.state.correctedAddressLine1,
          landmark: bundle.state.correctedLandmark,
          city: bundle.state.correctedCity,
          pincode: bundle.state.correctedPincode,
          paymentPreference: bundle.state.paymentPreference,
          isConfirmedByCustomer: bundle.state.isConfirmedByCustomer,
        },
        recentMessages: [
          ...bundle.recentMessages,
          {
            senderType: "CUSTOMER",
            content: input.customerMessage,
            language: bundle.detectedLanguage,
          },
        ],
        brandConfig,
      },
      customerMessage: input.customerMessage,
      correlationId: input.correlationId,
    });

    const decision = agentResult.output;
    const activeLanguage = brandConfig.supportedLanguages.includes(decision.detectedLanguage)
      ? decision.detectedLanguage
      : languageFallback;

    // 6. Global interrupt: OPT_OUT (from LLM fallback if not caught by deterministic command)
    if (decision.intent === "OPT_OUT" || decision.safetyFlags.optOutDetected) {
      return this.executeOptOutEnforcement(bundle, activeLanguage, "AGENT_OPT_OUT", input);
    }

    // 6. Global interrupt: ABUSIVE_MESSAGE
    if (decision.intent === "ABUSIVE_MESSAGE" || decision.safetyFlags.abuseDetected) {
      return this.finalizeTurn(bundle, activeLanguage, decision.suggestedResponse, {
        conversationStatus: ConversationStatus.CLOSED,
        workflowState: "COMPLETED",
        currentIntent: decision.intent,
        resolvedAt: new Date(),
        ndrProcessingStatus: NdrProcessingStatus.HANDED_OVER,
        statePatch: {
          outcome: ResolutionOutcome.CLOSED_POLITELY,
          resolvedAt: new Date(),
        },
        timelineEvents: [
          {
            eventType: "CONVERSATION_CLOSED_ABUSE",
            description: "Conversation closed politely due to abusive message.",
            actorType: TimelineActorType.SYSTEM,
          },
        ],
      });
    }

    // 7. Global interrupt: CANCELLATION before TMS dispatch
    if (decision.intent === "CANCELLATION" && !bundle.state.isConfirmedByCustomer) {
      const reply = buildCancelledResponse(activeLanguage);
      return this.finalizeTurn(bundle, activeLanguage, reply, {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: "CANCELLED",
        currentIntent: decision.intent,
        statePatch: {
          requestedDateIst: null,
          requestedSlot: null,
          correctedAddressLine1: null,
          correctedLandmark: null,
          correctedCity: null,
          correctedPincode: null,
          paymentPreference: null,
          isConfirmedByCustomer: false,
        },
        timelineEvents: [
          {
            eventType: "WORKFLOW_CANCELLED",
            description: "Customer cancelled pending rescue request before dispatch.",
            actorType: TimelineActorType.CUSTOMER,
          },
        ],
      });
    }

    // Explicit human takeover request or model-recommended human escalation
    if (
      decision.suggestedNextStep === "ESCALATE_HUMAN" &&
      this.takeoverService
    ) {
      await this.takeoverService.requestTakeover({
        brandId: bundle.brandId,
        shipmentId: bundle.shipmentId,
        conversationId: bundle.conversationId,
        ndrEventId: bundle.ndrEventId,
        reason: decision.reasoning || "Customer or agent requested human assistance.",
      });
      return this.finalizeTurn(bundle, activeLanguage, decision.suggestedResponse, {
        conversationStatus: ConversationStatus.HUMAN_TAKEOVER,
        workflowState: "ESCALATED",
        currentIntent: decision.intent,
        statePatch: { outcome: ResolutionOutcome.HUMAN_HANDOVER },
      });
    }

    // 8. Global interrupt: OFF_TOPIC
    if (decision.intent === "OFF_TOPIC") {
      return this.finalizeTurn(bundle, activeLanguage, decision.suggestedResponse, {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: bundle.workflowState,
        currentIntent: decision.intent,
        statePatch: {},
      });
    }

    // 9. Reason-specific workflows
    switch (bundle.ndrReasonCode) {
      case NdrReasonCode.CUSTOMER_NOT_REACHABLE:
      case NdrReasonCode.FUTURE_DELIVERY_REQUESTED:
        return this.handleReattemptFlow(bundle, decision, activeLanguage, input);

      case NdrReasonCode.ADDRESS_ISSUE:
        return this.handleAddressFlow(bundle, decision, activeLanguage, input);

      case NdrReasonCode.COD_NOT_READY:
        return this.handleCodNotReadyFlow(bundle, decision, activeLanguage, input);

      case NdrReasonCode.CUSTOMER_REFUSED:
        return this.handleRefusalFlow(bundle, decision, activeLanguage, input);

      case NdrReasonCode.OTHER:
      default:
        return this.finalizeTurn(bundle, activeLanguage, decision.suggestedResponse, {
          conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
          workflowState: "COLLECTING_INFO",
          currentIntent: decision.intent,
          statePatch: {},
        });
    }
  }

  private async handleReattemptFlow(
    bundle: WorkflowConversationBundle,
    decision: AgentStructuredOutput,
    language: LanguageCode,
    input: WorkflowMessageInput
  ): Promise<WorkflowTurnResult> {
    const isPositiveConfirm = isAwaitingConfirmationPositive(
      bundle,
      decision,
      input.customerMessage
    );

    // Execute confirmed reattempt
    if (
      isPositiveConfirm &&
      bundle.state.requestedDateIst &&
      bundle.state.requestedSlot
    ) {
      const dateIso = formatPgDateAsIso(bundle.state.requestedDateIst)!;
      const tmsSlot = toTmsSlot(bundle.state.requestedSlot);

      return this.executeAndFinalizeTmsWrite(bundle, language, {
        operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
        logicalActionId: `${dateIso}:${tmsSlot}`,
        credentials: input.credentials,
        requestMetadata: { date: dateIso, slot: tmsSlot },
        outcome: ResolutionOutcome.REATTEMPT_SCHEDULED,
        shipmentPatch: { status: ShipmentStatus.REATTEMPT_SCHEDULED },
        successAction: "REATTEMPT",
        dispatch: (idempotencyKey) =>
          this.tmsClient.scheduleReattempt(
            input.credentials,
            bundle.awb,
            { date: dateIso, slot: tmsSlot, note: "Customer confirmed delivery slot" },
            idempotencyKey,
            { correlationId: input.correlationId }
          ),
      });
    }

    // Collect and validate date & slot deterministically
    const hasNewDateInput = Boolean(
      decision.extractedEntities.requestedDateIso ||
        decision.extractedEntities.requestedDateExpression
    );
    const hasNewSlotInput = Boolean(decision.extractedEntities.requestedSlot);

    if (!hasNewDateInput && !hasNewSlotInput) {
      if (
        bundle.workflowState === "AWAITING_CONFIRMATION" &&
        bundle.state.requestedDateIst &&
        bundle.state.requestedSlot
      ) {
        const dateIso = formatPgDateAsIso(bundle.state.requestedDateIst)!;
        const confirmPrompt = buildReattemptConfirmationPrompt(
          language,
          dateIso,
          bundle.state.requestedSlot
        );
        return this.finalizeTurn(bundle, language, confirmPrompt, {
          conversationStatus: ConversationStatus.AWAITING_CONFIRMATION,
          workflowState: "AWAITING_CONFIRMATION",
          currentIntent: decision.intent,
          statePatch: {},
        });
      }
      return this.finalizeTurn(bundle, language, decision.suggestedResponse, {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: "COLLECTING_INFO",
        currentIntent: decision.intent,
        statePatch: {},
      });
    }

    const dateResult = hasNewDateInput
      ? validateReattemptDate({
          requestedDateIso: decision.extractedEntities.requestedDateIso,
          requestedDateExpression: decision.extractedEntities.requestedDateExpression,
          now: input.now,
        })
      : bundle.state.requestedDateIst
        ? {
            valid: true,
            dateIso: formatPgDateAsIso(bundle.state.requestedDateIst)!,
            dateForPg: bundle.state.requestedDateIst,
          }
        : { valid: false, reason: "Please share a valid delivery date." };

    if (!dateResult.valid || !dateResult.dateIso || !dateResult.dateForPg) {
      const reply = buildValidationErrorMessage(
        language,
        dateResult.reason ?? "Invalid delivery date."
      );
      return this.finalizeTurn(bundle, language, reply, {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: "COLLECTING_INFO",
        currentIntent: decision.intent,
        statePatch: {},
        timelineEvents: [
          {
            eventType: "DATE_VALIDATION_FAILED",
            description: dateResult.reason ?? "Invalid reattempt date.",
            actorType: TimelineActorType.SYSTEM,
          },
        ],
      });
    }

    const slotResult = hasNewSlotInput
      ? validateDeliverySlot(decision.extractedEntities.requestedSlot)
      : bundle.state.requestedSlot
        ? { valid: true, slot: bundle.state.requestedSlot }
        : { valid: false, reason: "Please specify morning, afternoon, or evening slot." };

    if (!slotResult.valid || !slotResult.slot) {
      const reply = buildValidationErrorMessage(
        language,
        slotResult.reason ?? "Please choose morning, afternoon, or evening."
      );
      return this.finalizeTurn(bundle, language, reply, {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: "COLLECTING_INFO",
        currentIntent: decision.intent,
        statePatch: {
          requestedDateIst: dateResult.dateForPg,
          isConfirmedByCustomer: false,
        },
      });
    }

    const confirmPrompt = buildReattemptConfirmationPrompt(
      language,
      dateResult.dateIso,
      slotResult.slot
    );

    return this.finalizeTurn(bundle, language, confirmPrompt, {
      conversationStatus: ConversationStatus.AWAITING_CONFIRMATION,
      workflowState: "AWAITING_CONFIRMATION",
      currentIntent: decision.intent,
      statePatch: {
        requestedDateIst: dateResult.dateForPg,
        requestedSlot: slotResult.slot,
        isConfirmedByCustomer: false,
      },
      timelineEvents: [
        {
          eventType: "REATTEMPT_SLOT_VALIDATED",
          description: `Validated reattempt ${dateResult.dateIso} (${slotResult.slot}); awaiting confirmation.`,
          actorType: TimelineActorType.SYSTEM,
          metadata: { date: dateResult.dateIso, slot: slotResult.slot },
        },
      ],
    });
  }

  private async handleAddressFlow(
    bundle: WorkflowConversationBundle,
    decision: AgentStructuredOutput,
    language: LanguageCode,
    input: WorkflowMessageInput
  ): Promise<WorkflowTurnResult> {
    const isPositiveConfirm = isAwaitingConfirmationPositive(
      bundle,
      decision,
      input.customerMessage
    );

    // Execute confirmed address update
    if (
      isPositiveConfirm &&
      bundle.state.correctedAddressLine1 &&
      bundle.state.correctedLandmark &&
      bundle.state.correctedCity &&
      bundle.state.correctedPincode
    ) {
      const payload = {
        line1: bundle.state.correctedAddressLine1,
        landmark: bundle.state.correctedLandmark,
        city: bundle.state.correctedCity,
        pincode: bundle.state.correctedPincode,
      };

      return this.executeAndFinalizeTmsWrite(bundle, language, {
        operationType: ShipmentOperationType.UPDATE_ADDRESS,
        logicalActionId: `${payload.pincode}:${payload.line1.slice(0, 24)}`,
        credentials: input.credentials,
        requestMetadata: {
          line1: payload.line1,
          landmark: payload.landmark,
          city: payload.city,
          pincode: payload.pincode,
        },
        outcome: ResolutionOutcome.ADDRESS_UPDATED,
        shipmentPatch: {
          status: ShipmentStatus.ADDRESS_UPDATED,
          addressLine1: payload.line1,
          landmark: payload.landmark,
          city: payload.city,
          pincode: payload.pincode,
        },
        successAction: "ADDRESS",
        dispatch: (idempotencyKey) =>
          this.tmsClient.updateAddress(input.credentials, bundle.awb, payload, idempotencyKey, {
            correlationId: input.correlationId,
          }),
      });
    }

    // Merge newly extracted address fields with unconfirmed pending fields (allows correction before confirmation)
    const candidate = {
      line1:
        decision.extractedEntities.addressLine1 ?? bundle.state.correctedAddressLine1,
      landmark:
        decision.extractedEntities.landmark ?? bundle.state.correctedLandmark,
      city: decision.extractedEntities.city ?? bundle.state.correctedCity,
      pincode: decision.extractedEntities.pincode ?? bundle.state.correctedPincode,
    };

    const hasAnyAddressField = Boolean(
      decision.extractedEntities.addressLine1 ||
        decision.extractedEntities.landmark ||
        decision.extractedEntities.city ||
        decision.extractedEntities.pincode
    );

    if (!hasAnyAddressField) {
      if (
        bundle.workflowState === "AWAITING_CONFIRMATION" &&
        bundle.state.correctedAddressLine1 &&
        bundle.state.correctedLandmark &&
        bundle.state.correctedCity &&
        bundle.state.correctedPincode
      ) {
        const confirmPrompt = buildAddressConfirmationPrompt(language, {
          line1: bundle.state.correctedAddressLine1,
          landmark: bundle.state.correctedLandmark,
          city: bundle.state.correctedCity,
          pincode: bundle.state.correctedPincode,
        });
        return this.finalizeTurn(bundle, language, confirmPrompt, {
          conversationStatus: ConversationStatus.AWAITING_CONFIRMATION,
          workflowState: "AWAITING_CONFIRMATION",
          currentIntent: decision.intent,
          statePatch: {},
        });
      }
      return this.finalizeTurn(bundle, language, decision.suggestedResponse, {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: "COLLECTING_INFO",
        currentIntent: decision.intent,
        statePatch: {},
      });
    }

    const validation = await validateAddressAndServiceability({
      candidate,
      tmsClient: this.tmsClient,
      credentials: input.credentials,
      correlationId: input.correlationId,
    });

    if (!validation.valid || !validation.normalized) {
      const reply = buildValidationErrorMessage(
        language,
        validation.reason ?? "Invalid or unserviceable address."
      );
      return this.finalizeTurn(bundle, language, reply, {
        conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
        workflowState: "COLLECTING_INFO",
        currentIntent: decision.intent,
        statePatch: {
          correctedAddressLine1: candidate.line1,
          correctedLandmark: candidate.landmark,
          correctedCity: candidate.city,
          // Never store an unserviceable pincode as validated state
          correctedPincode:
            validation.errorCode === "UNSERVICEABLE_PINCODE" ||
            validation.errorCode === "INVALID_PINCODE_FORMAT"
              ? null
              : candidate.pincode,
          isConfirmedByCustomer: false,
        },
        timelineEvents: [
          {
            eventType: "ADDRESS_VALIDATION_FAILED",
            description: validation.reason ?? "Address validation failed.",
            actorType: TimelineActorType.SYSTEM,
            metadata: { errorCode: validation.errorCode },
          },
        ],
      });
    }

    const confirmPrompt = buildAddressConfirmationPrompt(language, validation.normalized);

    return this.finalizeTurn(bundle, language, confirmPrompt, {
      conversationStatus: ConversationStatus.AWAITING_CONFIRMATION,
      workflowState: "AWAITING_CONFIRMATION",
      currentIntent: decision.intent,
      statePatch: {
        correctedAddressLine1: validation.normalized.line1,
        correctedLandmark: validation.normalized.landmark,
        correctedCity: validation.normalized.city,
        correctedPincode: validation.normalized.pincode,
        isConfirmedByCustomer: false,
      },
      timelineEvents: [
        {
          eventType: "ADDRESS_VALIDATED",
          description: `Address and pincode ${validation.normalized.pincode} verified serviceable.`,
          actorType: TimelineActorType.SYSTEM,
          metadata: { pincode: validation.normalized.pincode },
        },
      ],
    });
  }

  private async handleCodNotReadyFlow(
    bundle: WorkflowConversationBundle,
    decision: AgentStructuredOutput,
    language: LanguageCode,
    input: WorkflowMessageInput
  ): Promise<WorkflowTurnResult> {
    const brandConfig = resolveBrandAgentConfig(bundle.brandId, bundle.brandConfig);

    const isPositiveConfirm =
      bundle.state.paymentPreference === PaymentMode.PREPAID &&
      (isAwaitingConfirmationPositive(bundle, decision, input.customerMessage) ||
        (bundle.workflowState === "AWAITING_CONFIRMATION" &&
          decision.extractedEntities.prepaidConfirmed === true));

    if (isPositiveConfirm) {
      return this.executeAndFinalizeTmsWrite(bundle, language, {
        operationType: ShipmentOperationType.SWITCH_PAYMENT_MODE,
        logicalActionId: "prepaid",
        credentials: input.credentials,
        requestMetadata: {
          mode: "prepaid",
          previousPaymentMode: bundle.paymentMode,
        },
        outcome: ResolutionOutcome.PREPAID_SWITCHED,
        shipmentPatch: {
          status: ShipmentStatus.PREPAID_SWITCHED,
          paymentMode: PaymentMode.PREPAID,
        },
        successAction: "PREPAID",
        dispatch: (idempotencyKey) =>
          this.tmsClient.switchPaymentMode(
            input.credentials,
            bundle.awb,
            { mode: "prepaid" },
            idempotencyKey,
            { correlationId: input.correlationId }
          ),
      });
    }

    // Customer declined prepaid or already has a pending reattempt confirmation -> route to reattempt flow
    if (
      (bundle.workflowState === "AWAITING_CONFIRMATION" &&
        bundle.state.requestedDateIst &&
        bundle.state.requestedSlot) ||
      decision.extractedEntities.customerConfirmation === "NEGATIVE" ||
      decision.intent === "REATTEMPT_REQUEST" ||
      decision.intent === "DATE_SELECTION"
    ) {
      return this.handleReattemptFlow(bundle, decision, language, input);
    }

    const wantsPrepaid =
      decision.intent === "PREPAID_REQUEST" || decision.extractedEntities.wantsPrepaid === true;

    if (wantsPrepaid) {
      if (!brandConfig.allowedActions.includes(ShipmentOperationType.SWITCH_PAYMENT_MODE)) {
        const reply = buildActionDisallowedResponse(language);
        return this.finalizeTurn(bundle, language, reply, {
          conversationStatus: ConversationStatus.HANDED_OVER,
          workflowState: "ESCALATED",
          currentIntent: decision.intent,
          ndrProcessingStatus: NdrProcessingStatus.HANDED_OVER,
          statePatch: { outcome: ResolutionOutcome.HUMAN_HANDOVER },
          timelineEvents: [
            {
              eventType: "PREPAID_DISALLOWED_BY_BRAND",
              description: "Prepaid conversion disallowed by brand configuration.",
              actorType: TimelineActorType.SYSTEM,
            },
          ],
        });
      }

      const confirmPrompt = buildPrepaidConfirmationPrompt(language);
      return this.finalizeTurn(bundle, language, confirmPrompt, {
        conversationStatus: ConversationStatus.AWAITING_CONFIRMATION,
        workflowState: "AWAITING_CONFIRMATION",
        currentIntent: decision.intent,
        statePatch: {
          paymentPreference: PaymentMode.PREPAID,
          isConfirmedByCustomer: false,
        },
      });
    }

    return this.finalizeTurn(bundle, language, decision.suggestedResponse, {
      conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
      workflowState: "COLLECTING_INFO",
      currentIntent: decision.intent,
      statePatch: {},
    });
  }

  private async handleRefusalFlow(
    bundle: WorkflowConversationBundle,
    decision: AgentStructuredOutput,
    language: LanguageCode,
    input: WorkflowMessageInput
  ): Promise<WorkflowTurnResult> {
    const brandConfig = resolveBrandAgentConfig(bundle.brandId, bundle.brandConfig);

    const isPositiveRtoConfirm =
      bundle.workflowState === "AWAITING_CONFIRMATION" &&
      bundle.state.outcome === ResolutionOutcome.CUSTOMER_REFUSED &&
      (decision.intent === "CONFIRMATION" ||
        decision.extractedEntities.customerConfirmation === "POSITIVE");

    if (isPositiveRtoConfirm) {
      return this.executeAndFinalizeTmsWrite(bundle, language, {
        operationType: ShipmentOperationType.CONFIRM_RTO,
        logicalActionId: "rto_confirmed",
        credentials: input.credentials,
        requestMetadata: { reason: "Customer confirmed refusal" },
        outcome: ResolutionOutcome.RTO_CONFIRMED,
        shipmentPatch: { status: ShipmentStatus.RTO_CONFIRMED },
        successAction: "RTO",
        dispatch: (idempotencyKey) =>
          this.tmsClient.confirmRto(
            input.credentials,
            bundle.awb,
            { reason: "Customer confirmed refusal" },
            idempotencyKey,
            { correlationId: input.correlationId }
          ),
      });
    }

    // Customer reconsidered and wants (or is confirming) a reattempt
    if (
      (bundle.workflowState === "AWAITING_CONFIRMATION" &&
        bundle.state.requestedDateIst &&
        bundle.state.requestedSlot &&
        bundle.state.outcome !== ResolutionOutcome.CUSTOMER_REFUSED) ||
      decision.intent === "REATTEMPT_REQUEST" ||
      decision.intent === "DATE_SELECTION" ||
      decision.intent === "SLOT_SELECTION"
    ) {
      return this.handleReattemptFlow(bundle, decision, language, input);
    }

    // Explicit refusal -> check brand policy and ask explicit RTO confirmation
    if (
      decision.intent === "DELIVERY_REFUSAL" ||
      decision.extractedEntities.customerConfirmation === "REFUSAL"
    ) {
      if (!brandConfig.allowedActions.includes(ShipmentOperationType.CONFIRM_RTO)) {
        const reply = buildActionDisallowedResponse(language);
        return this.finalizeTurn(bundle, language, reply, {
          conversationStatus: ConversationStatus.HANDED_OVER,
          workflowState: "ESCALATED",
          currentIntent: decision.intent,
          ndrProcessingStatus: NdrProcessingStatus.HANDED_OVER,
          statePatch: { outcome: ResolutionOutcome.HUMAN_HANDOVER },
          timelineEvents: [
            {
              eventType: "RTO_DISALLOWED_BY_BRAND",
              description: "RTO confirmation disallowed by brand configuration.",
              actorType: TimelineActorType.SYSTEM,
            },
          ],
        });
      }

      const confirmPrompt = buildRtoConfirmationPrompt(language);
      return this.finalizeTurn(bundle, language, confirmPrompt, {
        conversationStatus: ConversationStatus.AWAITING_CONFIRMATION,
        workflowState: "AWAITING_CONFIRMATION",
        currentIntent: decision.intent,
        statePatch: {
          outcome: ResolutionOutcome.CUSTOMER_REFUSED,
          isConfirmedByCustomer: false,
        },
      });
    }

    // Ambiguous response: never initiate RTO on ambiguity
    return this.finalizeTurn(bundle, language, decision.suggestedResponse, {
      conversationStatus: ConversationStatus.AWAITING_CUSTOMER,
      workflowState: "COLLECTING_INFO",
      currentIntent: decision.intent,
      statePatch: {},
    });
  }

  private async executeAndFinalizeTmsWrite(
    bundle: WorkflowConversationBundle,
    language: LanguageCode,
    params: {
      operationType: ShipmentOperationType;
      logicalActionId: string;
      credentials: TmsTenantCredentials;
      requestMetadata: Record<string, unknown>;
      outcome: ResolutionOutcome;
      shipmentPatch: {
        status: ShipmentStatus;
        paymentMode?: PaymentMode;
        addressLine1?: string;
        landmark?: string | null;
        city?: string;
        pincode?: string;
      };
      successAction: "REATTEMPT" | "ADDRESS" | "PREPAID" | "RTO";
      dispatch: (idempotencyKey: string) => Promise<{
        statusCode: number;
        data: Record<string, unknown>;
        correlationId: string;
        idempotencyKey?: string;
      }>;
    }
  ): Promise<WorkflowTurnResult> {
    const brandConfig = resolveBrandAgentConfig(bundle.brandId, bundle.brandConfig);
    const actionCheck = this.policyService.canExecuteAction(brandConfig, params.operationType);

    if (!actionCheck.allowed) {
      const reply = buildActionDisallowedResponse(language);
      return this.finalizeTurn(bundle, language, reply, {
        conversationStatus: ConversationStatus.HANDED_OVER,
        workflowState: "ESCALATED",
        ndrProcessingStatus: NdrProcessingStatus.HANDED_OVER,
        statePatch: { outcome: ResolutionOutcome.HUMAN_HANDOVER },
      });
    }

    const idempotencyKey = generateIdempotencyKey({
      brandId: bundle.brandId,
      shipmentId: bundle.shipmentId,
      ndrEventId: bundle.ndrEventId,
      operationType: params.operationType,
      logicalActionId: params.logicalActionId,
    });

    const execResult = await this.idempotencyService.execute(
      {
        brandId: bundle.brandId,
        shipmentId: bundle.shipmentId,
        ndrEventId: bundle.ndrEventId,
        conversationId: bundle.conversationId,
        operationType: params.operationType,
        idempotencyKey,
        requestReference: `${bundle.awb}:${getIstDateString()}`,
        requestMetadata: params.requestMetadata,
      },
      params.dispatch
    );

    let finalOp = execResult.operation;

    // Attempt safe reconciliation if response was lost (UNKNOWN)
    if (finalOp.status === OperationStatus.UNKNOWN) {
      try {
        const reconciled = await this.reconciliationService.reconcileUnknownOperation(
          params.credentials,
          bundle.awb,
          idempotencyKey
        );
        finalOp = reconciled.operation;
      } catch {
        // Keep UNKNOWN if reconciliation check itself fails
      }
    }

    const now = new Date();

    if (finalOp.status === OperationStatus.SUCCEEDED) {
      const reply = this.policyService.mapOperationStateToResponse(
        language,
        toPolicyStage(finalOp.status),
        params.successAction
      );
      const result = await this.finalizeTurn(bundle, language, reply, {
        conversationStatus: ConversationStatus.RESOLVED,
        workflowState: "COMPLETED",
        resolvedAt: now,
        ndrProcessingStatus: NdrProcessingStatus.RESOLVED,
        shipmentPatch: params.shipmentPatch,
        statePatch: {
          outcome: params.outcome,
          isConfirmedByCustomer: true,
          confirmedAt: bundle.state.confirmedAt ?? now,
          resolvedAt: now,
        },
        timelineEvents: [
          {
            eventType: "TMS_OPERATION_SUCCEEDED",
            description: `${params.operationType} confirmed by TMS.`,
            actorType: TimelineActorType.TMS,
            operationId: finalOp.id,
            metadata: { idempotencyKey, operationType: params.operationType },
          },
        ],
      });

      await this.recordShadowExecution(bundle, params.operationType, "SUCCEEDED");

      return {
        ...result,
        operationType: params.operationType,
        operationStatus: finalOp.status,
        idempotencyKey,
      };
    }

    if (
      finalOp.status === OperationStatus.UNKNOWN ||
      finalOp.status === OperationStatus.IN_PROGRESS ||
      finalOp.status === OperationStatus.PENDING
    ) {
      const reply = this.policyService.mapOperationStateToResponse(
        language,
        toPolicyStage(finalOp.status),
        params.successAction
      );
      const result = await this.finalizeTurn(bundle, language, reply, {
        conversationStatus: ConversationStatus.AWAITING_CONFIRMATION,
        workflowState:
          finalOp.status === OperationStatus.UNKNOWN ? "TMS_UNKNOWN" : "TMS_PENDING",
        statePatch: {
          isConfirmedByCustomer: true,
          confirmedAt: bundle.state.confirmedAt ?? now,
        },
        timelineEvents:
          finalOp.status === OperationStatus.UNKNOWN
            ? [
                {
                  eventType: "TMS_OPERATION_UNKNOWN",
                  description: `${params.operationType} outcome is UNKNOWN; preserved for reconciliation.`,
                  actorType: TimelineActorType.TMS,
                  operationId: finalOp.id,
                  metadata: { idempotencyKey, operationType: params.operationType },
                },
              ]
            : undefined,
      });

      await this.recordShadowExecution(bundle, params.operationType, "SUCCEEDED");

      return {
        ...result,
        operationType: params.operationType,
        operationStatus: finalOp.status,
        idempotencyKey,
      };
    }

    // FAILED
    await this.recordShadowExecution(bundle, params.operationType, "FAILED");
    const reply = this.policyService.mapOperationStateToResponse(
      language,
      toPolicyStage(finalOp.status),
      params.successAction
    );
    const result = await this.finalizeTurn(bundle, language, reply, {
      conversationStatus: ConversationStatus.HANDED_OVER,
      workflowState: "TMS_FAILED",
      ndrProcessingStatus: NdrProcessingStatus.HANDED_OVER,
      statePatch: {
        outcome: ResolutionOutcome.HUMAN_HANDOVER,
        isConfirmedByCustomer: true,
        confirmedAt: bundle.state.confirmedAt ?? now,
      },
      timelineEvents: [
        {
          eventType: "TMS_OPERATION_FAILED",
          description: `${params.operationType} failed in TMS.`,
          actorType: TimelineActorType.TMS,
          operationId: finalOp.id,
          metadata: {
            idempotencyKey,
            operationType: params.operationType,
            errorCode: finalOp.lastErrorCode,
          },
        },
      ],
    });

    return {
      ...result,
      operationType: params.operationType,
      operationStatus: finalOp.status,
      idempotencyKey,
    };
  }

  private async finalizeTurn(
    bundle: WorkflowConversationBundle,
    language: LanguageCode,
    responseText: string,
    update: {
      conversationStatus: ConversationStatus;
      workflowState: WorkflowState;
      currentIntent?: string | null;
      resolvedAt?: Date | null;
      ndrProcessingStatus?: NdrProcessingStatus;
      shipmentPatch?: {
        status?: ShipmentStatus;
        paymentMode?: PaymentMode;
        addressLine1?: string;
        landmark?: string | null;
        city?: string;
        pincode?: string;
      };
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
      timelineEvents?: Array<{
        eventType: string;
        description: string;
        actorType: TimelineActorType;
        actorId?: string | null;
        operationId?: string | null;
        metadata?: Record<string, unknown> | null;
      }>;
    }
  ): Promise<WorkflowTurnResult> {
    const enforced = this.policyService.enforceSafeCustomerResponse({
      candidateText: responseText,
      language,
    });
    const safeResponseText = enforced.text;

    await this.repository.appendMessage({
      conversationId: bundle.conversationId,
      senderType: MessageSenderType.AI_AGENT,
      content: safeResponseText,
      language,
    });

    await this.repository.saveWorkflowUpdate({
      conversationId: bundle.conversationId,
      brandId: bundle.brandId,
      shipmentId: bundle.shipmentId,
      ndrEventId: bundle.ndrEventId,
      conversationStatus: update.conversationStatus,
      workflowState: update.workflowState,
      currentIntent: update.currentIntent,
      detectedLanguage: language,
      resolvedAt: update.resolvedAt,
      ndrProcessingStatus: update.ndrProcessingStatus,
      shipmentPatch: update.shipmentPatch,
      statePatch: update.statePatch,
      timelineEvents: update.timelineEvents,
    });

    return {
      conversationId: bundle.conversationId,
      workflowState: update.workflowState,
      conversationStatus: update.conversationStatus,
      language,
      responseText: safeResponseText,
      duplicateMessageSkipped: false,
      timelineEventsRecorded: (update.timelineEvents ?? []).map((e) => e.eventType),
    };
  }

  private async executeOptOutEnforcement(
    bundle: WorkflowConversationBundle,
    language: LanguageCode,
    source: string,
    input: WorkflowMessageInput
  ): Promise<WorkflowTurnResult> {
    const now = new Date();
    let opStatus: OperationStatus = OperationStatus.SUCCEEDED;
    let idempotencyKey: string | undefined;

    // 1. Persist local opt-out & suppress reminders/conversations first (fail safely if persistence fails)
    if (this.optOutService) {
      try {
        await this.optOutService.enforceOptOut({
          identity: {
            brandId: bundle.brandId,
            customerId: bundle.customerId,
            phoneHash: bundle.customerPhoneHash,
            hasReliablePhoneIdentity: bundle.hasReliablePhoneIdentity,
          },
          source,
          shipmentId: bundle.shipmentId,
          ndrEventId: bundle.ndrEventId,
          conversationId: bundle.conversationId,
        });
      } catch {
        // Never continue automated outreach if opt-out persistence fails
        return {
          conversationId: bundle.conversationId,
          workflowState: "OPTED_OUT",
          conversationStatus: ConversationStatus.OPTED_OUT,
          language,
          responseText: this.policyService.mapOperationStateToResponse(
            language,
            "FAILED",
            "OPT_OUT"
          ),
          duplicateMessageSkipped: false,
          suppressed: true,
          timelineEventsRecorded: [],
        };
      }
    }

    // 2. Dispatch TMS opt-out if allowed by brand configuration
    const brandConfig = resolveBrandAgentConfig(bundle.brandId, bundle.brandConfig);
    if (this.policyService.canExecuteAction(brandConfig, ShipmentOperationType.OPT_OUT).allowed) {
      idempotencyKey = generateIdempotencyKey({
        brandId: bundle.brandId,
        shipmentId: bundle.shipmentId,
        ndrEventId: bundle.ndrEventId,
        operationType: ShipmentOperationType.OPT_OUT,
        logicalActionId: "opt_out",
      });

      const execRes = await this.idempotencyService.execute(
        {
          brandId: bundle.brandId,
          shipmentId: bundle.shipmentId,
          ndrEventId: bundle.ndrEventId,
          conversationId: bundle.conversationId,
          operationType: ShipmentOperationType.OPT_OUT,
          idempotencyKey,
          requestReference: `${bundle.awb}:opt-out`,
          requestMetadata: { source },
        },
        (key) =>
          this.tmsClient.optOut(input.credentials, bundle.awb, key, {
            correlationId: input.correlationId,
          })
      );
      opStatus = execRes.operation.status;
    }

    const ackText = this.policyService.mapOperationStateToResponse(
      language,
      toPolicyStage(opStatus),
      "OPT_OUT"
    );

    const turn = await this.finalizeTurn(bundle, language, ackText, {
      conversationStatus: ConversationStatus.OPTED_OUT,
      workflowState: "OPTED_OUT",
      currentIntent: "OPT_OUT",
      resolvedAt: now,
      ndrProcessingStatus: NdrProcessingStatus.OPTED_OUT,
      shipmentPatch: { status: ShipmentStatus.OPTED_OUT },
      statePatch: {
        outcome: ResolutionOutcome.OPTED_OUT,
        resolvedAt: now,
      },
      timelineEvents: [
        {
          eventType: "CUSTOMER_OPTED_OUT",
          description: "Customer requested STOP/opt-out; automated outreach suppressed.",
          actorType: TimelineActorType.CUSTOMER,
          metadata: { source, operationStatus: opStatus },
        },
      ],
    });

    return {
      ...turn,
      operationType: ShipmentOperationType.OPT_OUT,
      operationStatus: opStatus,
      idempotencyKey,
      suppressed: true,
    };
  }
  private async recordShadowExecution(
    bundle: WorkflowConversationBundle,
    operationType: ShipmentOperationType,
    executionStatus: "SUCCEEDED" | "FAILED"
  ): Promise<void> {
    if (!this.shadowService) return;
    try {
      const executedAction: RecoveryActionCode =
        operationType === ShipmentOperationType.SCHEDULE_REATTEMPT
          ? RecoveryActionCode.OFFER_REATTEMPT
          : operationType === ShipmentOperationType.UPDATE_ADDRESS
            ? RecoveryActionCode.REQUEST_ADDRESS_CONFIRMATION
            : operationType === ShipmentOperationType.SWITCH_PAYMENT_MODE
              ? RecoveryActionCode.REQUEST_PREPAID_CONFIRMATION
              : RecoveryActionCode.HUMAN_REVIEW;

      const existing = await this.shadowService.findLatestDecisionForConversation(
        bundle.conversationId,
        bundle.brandId
      );
      if (existing) {
        await this.shadowService.recordActionExecution({
          decisionId: existing.decisionId,
          executedAction,
          executionStatus,
        });
      }
    } catch {
      // Non-blocking instrumentation: never fail workflow turn on shadow logging error.
    }
  }
}
