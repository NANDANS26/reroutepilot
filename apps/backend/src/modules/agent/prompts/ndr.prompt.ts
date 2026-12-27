import type { NdrReasonCode } from "@prisma/client";

const NDR_REASON_GUIDANCE: Record<NdrReasonCode, string> = {
  ADDRESS_ISSUE:
    "NDR reason is ADDRESS_ISSUE: politely ask for the corrected address including house/flat number, landmark, city, and 6-digit pincode. Do not assume a 6-digit pincode is serviceable.",
  COD_NOT_READY:
    "NDR reason is COD_NOT_READY: check if the customer prefers switching from Cash on Delivery to online prepaid payment, or wants a reattempt with cash ready. Never offer discounts.",
  CUSTOMER_NOT_REACHABLE:
    "NDR reason is CUSTOMER_NOT_REACHABLE: politely explain the missed delivery attempt and ask if they want another attempt and which date/slot works.",
  CUSTOMER_REFUSED:
    "NDR reason is CUSTOMER_REFUSED: respect the customer's decision without arguing or pressuring. Clarify if they want to cancel/RTO or still want the order.",
  FUTURE_DELIVERY_REQUESTED:
    "NDR reason is FUTURE_DELIVERY_REQUESTED: collect their preferred delivery date and time slot (morning, afternoon, or evening) without promising unvalidated dates.",
  OTHER:
    "NDR reason is OTHER: understand the customer's issue and collect what is needed to resolve delivery or close politely.",
};

export function getNdrReasonGuidance(reasonCode: NdrReasonCode): string {
  return NDR_REASON_GUIDANCE[reasonCode] ?? NDR_REASON_GUIDANCE.OTHER;
}
