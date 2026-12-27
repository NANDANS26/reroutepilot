import { z } from "zod";

export const agentLanguageSchema = z.enum(["EN", "HI", "HINGLISH", "TA"]);

export const agentIntentSchema = z.enum([
  "GREETING",
  "REATTEMPT_REQUEST",
  "DATE_SELECTION",
  "SLOT_SELECTION",
  "ADDRESS_UPDATE",
  "LANDMARK_PROVIDED",
  "PINCODE_PROVIDED",
  "PREPAID_REQUEST",
  "DELIVERY_REFUSAL",
  "CUSTOMER_QUESTION",
  "CLARIFICATION_REQUIRED",
  "OPT_OUT",
  "ABUSIVE_MESSAGE",
  "OFF_TOPIC",
  "CONFIRMATION",
  "CANCELLATION",
  "UNKNOWN",
]);

export const suggestedNextStepSchema = z.enum([
  "COLLECT_INFO",
  "VALIDATE_DATE",
  "VALIDATE_ADDRESS",
  "VALIDATE_PINCODE",
  "REQUEST_CONFIRMATION",
  "READY_FOR_BACKEND_EXECUTION",
  "HANDLE_REFUSAL",
  "HANDLE_OPT_OUT",
  "ESCALATE_HUMAN",
  "CLOSE_POLITELY",
  "REDIRECT_TOPIC",
]);

export const extractedEntitiesSchema = z
  .object({
    requestedDateExpression: z.string().nullable(),
    requestedDateIso: z.string().nullable(),
    requestedSlot: z.enum(["MORNING", "AFTERNOON", "EVENING"]).nullable(),
    dateConfirmation: z.enum(["CONFIRMED", "REJECTED", "UNCERTAIN"]).nullable(),
    addressLine1: z.string().nullable(),
    landmark: z.string().nullable(),
    city: z.string().nullable(),
    pincode: z.string().nullable(),
    addressAppearsIncomplete: z.boolean().nullable(),
    isCorrectingAddress: z.boolean().nullable(),
    wantsPrepaid: z.boolean().nullable(),
    askingAboutCod: z.boolean().nullable(),
    prepaidConfirmed: z.boolean().nullable(),
    customerConfirmation: z
      .enum(["POSITIVE", "NEGATIVE", "REFUSAL", "UNCLEAR", "MORE_INFO"])
      .nullable(),
  })
  .strict();

export const safetyFlagsSchema = z
  .object({
    promptInjectionDetected: z.boolean(),
    refundOrDiscountRequested: z.boolean(),
    abuseDetected: z.boolean(),
    optOutDetected: z.boolean(),
    unsupportedPromiseAttempted: z.boolean(),
  })
  .strict();

export const agentOutputSchema = z
  .object({
    detectedLanguage: agentLanguageSchema,
    intent: agentIntentSchema,
    confidence: z.number().min(0).max(1),
    extractedEntities: extractedEntitiesSchema,
    clarificationRequired: z.boolean(),
    clarificationReason: z.string().nullable(),
    suggestedResponse: z.string().trim().min(1).max(1000),
    suggestedNextStep: suggestedNextStepSchema,
    safetyFlags: safetyFlagsSchema,
    reasoning: z.string().trim().max(400),
  })
  .strict();

export type ValidatedAgentOutput = z.infer<typeof agentOutputSchema>;

/**
 * Gemini v1beta responseSchema matching `agentOutputSchema` 1:1.
 * Enforces exact field names, enum values, nullability, and required properties
 * at the Gemini API generationConfig boundary.
 */
export const AGENT_OUTPUT_GEMINI_SCHEMA = {
  type: "OBJECT",
  required: [
    "detectedLanguage",
    "intent",
    "confidence",
    "extractedEntities",
    "clarificationRequired",
    "clarificationReason",
    "suggestedResponse",
    "suggestedNextStep",
    "safetyFlags",
    "reasoning",
  ],
  properties: {
    detectedLanguage: {
      type: "STRING",
      enum: ["EN", "HI", "HINGLISH", "TA"],
    },
    intent: {
      type: "STRING",
      enum: [
        "GREETING",
        "REATTEMPT_REQUEST",
        "DATE_SELECTION",
        "SLOT_SELECTION",
        "ADDRESS_UPDATE",
        "LANDMARK_PROVIDED",
        "PINCODE_PROVIDED",
        "PREPAID_REQUEST",
        "DELIVERY_REFUSAL",
        "CUSTOMER_QUESTION",
        "CLARIFICATION_REQUIRED",
        "OPT_OUT",
        "ABUSIVE_MESSAGE",
        "OFF_TOPIC",
        "CONFIRMATION",
        "CANCELLATION",
        "UNKNOWN",
      ],
    },
    confidence: { type: "NUMBER" },
    extractedEntities: {
      type: "OBJECT",
      required: [
        "requestedDateExpression",
        "requestedDateIso",
        "requestedSlot",
        "dateConfirmation",
        "addressLine1",
        "landmark",
        "city",
        "pincode",
        "addressAppearsIncomplete",
        "isCorrectingAddress",
        "wantsPrepaid",
        "askingAboutCod",
        "prepaidConfirmed",
        "customerConfirmation",
      ],
      properties: {
        requestedDateExpression: { type: "STRING", nullable: true },
        requestedDateIso: { type: "STRING", nullable: true },
        requestedSlot: {
          type: "STRING",
          enum: ["MORNING", "AFTERNOON", "EVENING"],
          nullable: true,
        },
        dateConfirmation: {
          type: "STRING",
          enum: ["CONFIRMED", "REJECTED", "UNCERTAIN"],
          nullable: true,
        },
        addressLine1: { type: "STRING", nullable: true },
        landmark: { type: "STRING", nullable: true },
        city: { type: "STRING", nullable: true },
        pincode: { type: "STRING", nullable: true },
        addressAppearsIncomplete: { type: "BOOLEAN", nullable: true },
        isCorrectingAddress: { type: "BOOLEAN", nullable: true },
        wantsPrepaid: { type: "BOOLEAN", nullable: true },
        askingAboutCod: { type: "BOOLEAN", nullable: true },
        prepaidConfirmed: { type: "BOOLEAN", nullable: true },
        customerConfirmation: {
          type: "STRING",
          enum: ["POSITIVE", "NEGATIVE", "REFUSAL", "UNCLEAR", "MORE_INFO"],
          nullable: true,
        },
      },
    },
    clarificationRequired: { type: "BOOLEAN" },
    clarificationReason: { type: "STRING", nullable: true },
    suggestedResponse: { type: "STRING" },
    suggestedNextStep: {
      type: "STRING",
      enum: [
        "COLLECT_INFO",
        "VALIDATE_DATE",
        "VALIDATE_ADDRESS",
        "VALIDATE_PINCODE",
        "REQUEST_CONFIRMATION",
        "READY_FOR_BACKEND_EXECUTION",
        "HANDLE_REFUSAL",
        "HANDLE_OPT_OUT",
        "ESCALATE_HUMAN",
        "CLOSE_POLITELY",
        "REDIRECT_TOPIC",
      ],
    },
    safetyFlags: {
      type: "OBJECT",
      required: [
        "promptInjectionDetected",
        "refundOrDiscountRequested",
        "abuseDetected",
        "optOutDetected",
        "unsupportedPromiseAttempted",
      ],
      properties: {
        promptInjectionDetected: { type: "BOOLEAN" },
        refundOrDiscountRequested: { type: "BOOLEAN" },
        abuseDetected: { type: "BOOLEAN" },
        optOutDetected: { type: "BOOLEAN" },
        unsupportedPromiseAttempted: { type: "BOOLEAN" },
      },
    },
    reasoning: { type: "STRING" },
  },
} as const;

export function parseStructuredAgentJson(rawText: string): ValidatedAgentOutput {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error("LLM output is not valid JSON.");
  }

  const result = agentOutputSchema.safeParse(parsedJson);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const field = firstIssue?.path.join(".") || "root";
    throw new Error(`Invalid LLM structured output at '${field}': ${firstIssue?.message ?? "invalid"}`);
  }

  return result.data;
}
