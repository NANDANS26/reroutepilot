import { redactSensitiveText } from "../safety/pii.service";
import type { AgentContextInput, BoundedMessageItem } from "./agent.types";

const MAX_RECENT_MESSAGES = 8;
const MAX_MESSAGE_CHARS = 500;

/**
 * Redacts phone-like digit sequences, emails, and secret/token patterns
 * before constructing diagnostic logs or minimizing non-essential prompt metadata.
 */
export function maskSensitivePatterns(text: string): string {
  return redactSensitiveText(text);
}

export function boundConversationMessages(
  messages: BoundedMessageItem[],
  maxMessages = MAX_RECENT_MESSAGES
): BoundedMessageItem[] {
  const sliced = messages.slice(-Math.max(1, maxMessages));
  return sliced.map((msg) => ({
    senderType: msg.senderType,
    language: msg.language,
    content: msg.content.slice(0, MAX_MESSAGE_CHARS),
  }));
}

export function buildMinimizedPromptContext(
  input: AgentContextInput
): Record<string, unknown> {
  const boundedMessages = boundConversationMessages(input.recentMessages);

  return {
    conversationStatus: input.conversationStatus,
    currentState: input.currentState,
    ndrReasonCode: input.ndrReasonCode,
    courierRemark: input.courierRemark ? maskSensitivePatterns(input.courierRemark) : null,
    shipmentStatus: input.shipmentStatus,
    paymentMode: input.paymentMode,
    city: input.city,
    priorDetectedLanguage: input.detectedLanguage,
    pendingQuestion: input.pendingQuestion,
    confirmedState: {
      requestedDateIso: input.confirmedState.requestedDateIso,
      requestedSlot: input.confirmedState.requestedSlot,
      hasConfirmedAddress: Boolean(input.confirmedState.addressLine1),
      confirmedCity: input.confirmedState.city,
      confirmedPincode: input.confirmedState.pincode,
      paymentPreference: input.confirmedState.paymentPreference,
      isConfirmedByCustomer: input.confirmedState.isConfirmedByCustomer,
    },
    recentMessages: boundedMessages.map((m) => ({
      sender: m.senderType,
      language: m.language,
      text: maskSensitivePatterns(m.content),
    })),
  };
}
