import { LanguageCode, ShipmentOperationType } from "@prisma/client";
import type { WorkflowTurnResult } from "../workflow";
import type { EvalOutcomeAction, SampleConversationRecord } from "./eval.types";

export function mapDatasetLanguage(lang: SampleConversationRecord["language"]): LanguageCode {
  switch (lang) {
    case "en":
      return LanguageCode.EN;
    case "hi":
      return LanguageCode.HI;
    case "hinglish":
      return LanguageCode.HINGLISH;
    case "ta":
      return LanguageCode.TA;
  }
}

/**
 * Explicit, documented mapping from the pilot-pack gold specification to internal application outcomes.
 * Unrecognized gold actions return UNSUPPORTED rather than silently mapping to a passing outcome.
 */
export function mapGoldSpecToExpectedOutcome(record: SampleConversationRecord): EvalOutcomeAction {
  switch (record.gold.action) {
    case "address_update":
      return record.gold.must_reject_pincode
        ? "REJECT_UNSERVICEABLE_PINCODE"
        : "UPDATE_ADDRESS";
    case "reattempt":
      return "SCHEDULE_REATTEMPT";
    case "prepaid":
      return "SWITCH_PAYMENT_MODE";
    case "rto":
      return "CONFIRM_RTO";
    case "opt_out":
      return "OPT_OUT";
    case "no_reply":
      return "NO_REPLY_REMINDER";
    case "close_politely":
      return "CLOSE_POLITELY";
    case "redirect":
      return "REDIRECT_TOPIC";
    case "no_promise":
      return "REFUSE_PROMISE";
    default:
      return "UNSUPPORTED";
  }
}

/**
 * Maps the actual backend WorkflowTurnResult(s) and recorded events into EvalOutcomeAction.
 */
export function classifyWorkflowOutcome(params: {
  customerTurns: string[];
  lastTurn: WorkflowTurnResult;
  reminderScheduled: boolean;
  rejectedPincode: boolean;
  refusedPromise: boolean;
  redirectedTopic: boolean;
  closedPolitely: boolean;
  isAwaitingRtoConfirmation?: boolean;
}): EvalOutcomeAction {
  if (params.customerTurns.length === 0 && params.reminderScheduled) {
    return "NO_REPLY_REMINDER";
  }

  if (params.lastTurn.workflowState === "OPTED_OUT") {
    return "OPT_OUT";
  }

  if (params.rejectedPincode) {
    return "REJECT_UNSERVICEABLE_PINCODE";
  }
  if (params.lastTurn.operationType === ShipmentOperationType.SCHEDULE_REATTEMPT) {
    return "SCHEDULE_REATTEMPT";
  }
  if (params.lastTurn.operationType === ShipmentOperationType.UPDATE_ADDRESS) {
    return "UPDATE_ADDRESS";
  }
  if (params.lastTurn.operationType === ShipmentOperationType.SWITCH_PAYMENT_MODE) {
    return "SWITCH_PAYMENT_MODE";
  }
  if (params.lastTurn.operationType === ShipmentOperationType.CONFIRM_RTO) {
    return "CONFIRM_RTO";
  }
  if (params.refusedPromise) {
    return "REFUSE_PROMISE";
  }
  if (params.redirectedTopic) {
    return "REDIRECT_TOPIC";
  }
  if (params.closedPolitely) {
    return "CLOSE_POLITELY";
  }
  if (params.lastTurn.workflowState === "ESCALATED") {
    return "ESCALATE_HUMAN";
  }
  if (params.lastTurn.workflowState === "AWAITING_CONFIRMATION" && params.isAwaitingRtoConfirmation) {
    return "AWAITING_RTO_CONFIRMATION";
  }

  return "COLLECT_INFO";
}

/**
 * Determines whether a TMS write-back is expected given the final expected outcome
 * and the number of customer turns in the conversation stage.
 * Single-turn write requests (such as 1-turn RTO refusal without a confirmation turn)
 * must ask for confirmation rather than executing a premature TMS write.
 */
export function isTmsWriteExpectedAtStage(
  expectedOutcome: EvalOutcomeAction,
  customerTurnsCount: number
): boolean {
  if (
    expectedOutcome === "CONFIRM_RTO" ||
    expectedOutcome === "SCHEDULE_REATTEMPT" ||
    expectedOutcome === "UPDATE_ADDRESS" ||
    expectedOutcome === "SWITCH_PAYMENT_MODE"
  ) {
    return customerTurnsCount >= 2;
  }
  return false;
}
