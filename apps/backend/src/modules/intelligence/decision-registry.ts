import {
  NdrReasonCode,
  PaymentMode,
  RecoveryActionCode,
  ShipmentOperationType,
} from "@prisma/client";

export interface ActionDefinition {
  code: RecoveryActionCode;
  requiresCustomerConfirmation: boolean;
  requiredTmsOperation: ShipmentOperationType | null;
  requiresPincodeValidation: boolean;
  description: string;
}

export const RECOVERY_ACTION_REGISTRY: Record<RecoveryActionCode, ActionDefinition> = {
  REQUEST_ADDRESS_CONFIRMATION: {
    code: RecoveryActionCode.REQUEST_ADDRESS_CONFIRMATION,
    requiresCustomerConfirmation: true,
    requiredTmsOperation: ShipmentOperationType.UPDATE_ADDRESS,
    requiresPincodeValidation: true,
    description: "Collect and confirm updated delivery address/landmark/pincode before TMS write.",
  },
  OFFER_REATTEMPT: {
    code: RecoveryActionCode.OFFER_REATTEMPT,
    requiresCustomerConfirmation: true,
    requiredTmsOperation: ShipmentOperationType.SCHEDULE_REATTEMPT,
    requiresPincodeValidation: false,
    description: "Offer another delivery attempt within permitted IST window.",
  },
  OFFER_DELIVERY_SLOT: {
    code: RecoveryActionCode.OFFER_DELIVERY_SLOT,
    requiresCustomerConfirmation: true,
    requiredTmsOperation: ShipmentOperationType.SCHEDULE_REATTEMPT,
    requiresPincodeValidation: false,
    description: "Offer specific morning/afternoon/evening delivery slot.",
  },
  OFFER_REDIRECT: {
    code: RecoveryActionCode.OFFER_REDIRECT,
    requiresCustomerConfirmation: true,
    requiredTmsOperation: ShipmentOperationType.UPDATE_ADDRESS,
    requiresPincodeValidation: true,
    description: "Offer alternate address/redirect subject to pincode serviceability.",
  },
  REQUEST_PREPAID_CONFIRMATION: {
    code: RecoveryActionCode.REQUEST_PREPAID_CONFIRMATION,
    requiresCustomerConfirmation: true,
    requiredTmsOperation: ShipmentOperationType.SWITCH_PAYMENT_MODE,
    requiresPincodeValidation: false,
    description: "Offer COD-to-PREPAID switch when brand policy permits.",
  },
  HUMAN_REVIEW: {
    code: RecoveryActionCode.HUMAN_REVIEW,
    requiresCustomerConfirmation: false,
    requiredTmsOperation: null,
    requiresPincodeValidation: false,
    description: "Escalate conversation to operations team for manual review.",
  },
};

export interface PolicyEligibilityInput {
  reasonCode: NdrReasonCode;
  paymentMode: PaymentMode;
  attemptNo: number;
  optedOut: boolean;
  allowedTmsOperations: ShipmentOperationType[];
}

export interface PolicyExclusionRecord {
  action: RecoveryActionCode;
  reason: string;
}

export interface PolicyEligibilityResult {
  eligibleActions: RecoveryActionCode[];
  exclusions: PolicyExclusionRecord[];
}

export function evaluateActionEligibility(
  input: PolicyEligibilityInput
): PolicyEligibilityResult {
  const allowedOps = new Set(input.allowedTmsOperations);
  const eligibleActions: RecoveryActionCode[] = [];
  const exclusions: PolicyExclusionRecord[] = [];

  if (input.optedOut) {
    for (const action of Object.keys(RECOVERY_ACTION_REGISTRY) as RecoveryActionCode[]) {
      if (action === RecoveryActionCode.HUMAN_REVIEW) {
        eligibleActions.push(action);
      } else {
        exclusions.push({ action, reason: "CUSTOMER_OPTED_OUT" });
      }
    }
    return { eligibleActions, exclusions };
  }

  for (const def of Object.values(RECOVERY_ACTION_REGISTRY)) {
    if (
      def.requiredTmsOperation &&
      !allowedOps.has(def.requiredTmsOperation)
    ) {
      exclusions.push({
        action: def.code,
        reason: `BRAND_DISALLOWS_${def.requiredTmsOperation}`,
      });
      continue;
    }

    if (
      def.code === RecoveryActionCode.REQUEST_PREPAID_CONFIRMATION &&
      input.paymentMode !== PaymentMode.COD
    ) {
      exclusions.push({
        action: def.code,
        reason: "ALREADY_PREPAID",
      });
      continue;
    }

    if (
      input.reasonCode === NdrReasonCode.CUSTOMER_REFUSED &&
      def.code === RecoveryActionCode.OFFER_DELIVERY_SLOT
    ) {
      exclusions.push({
        action: def.code,
        reason: "REFUSAL_REQUIRES_CONFIRMATION_OR_HUMAN_REVIEW",
      });
      continue;
    }

    eligibleActions.push(def.code);
  }

  return { eligibleActions, exclusions };
}
