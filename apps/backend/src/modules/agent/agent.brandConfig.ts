import { LanguageCode, ShipmentOperationType } from "@prisma/client";
import { z } from "zod";
import type { AgentLanguage, BrandAgentConfig } from "./agent.types";

const FORBIDDEN_TONE_PATTERNS = [
  /\b(refund|discount|cashback|coupon|promo\s*code|free\s+delivery|waive|compensation)\b/i,
  /\b(guaranteed?\s+delivery|100%\s+sure|exact\s+time)\b/i,
  /\b(api[_\s-]*key|bearer|secret|password|token)\b/i,
];

const brandAgentConfigSchema = z.object({
  brandId: z.string().min(1),
  version: z.number().int().min(1).default(1),
  communicationTone: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .refine(
      (val) => !FORBIDDEN_TONE_PATTERNS.some((pattern) => pattern.test(val)),
      "Communication tone must not encourage refunds, discounts, delivery guarantees, or secrets."
    )
    .default("helpful_concise"),
  supportedLanguages: z
    .array(z.enum(["EN", "HI", "HINGLISH", "TA"]))
    .min(1)
    .transform((arr) => Array.from(new Set(arr)))
    .default([
      LanguageCode.EN,
      LanguageCode.HI,
      LanguageCode.HINGLISH,
      LanguageCode.TA,
    ]),
  allowedActions: z
    .array(
      z.enum([
        "SCHEDULE_REATTEMPT",
        "UPDATE_ADDRESS",
        "SWITCH_PAYMENT_MODE",
        "CONFIRM_RTO",
        "OPT_OUT",
      ])
    )
    .min(1)
    .transform((arr) => Array.from(new Set(arr)))
    .default([
      ShipmentOperationType.SCHEDULE_REATTEMPT,
      ShipmentOperationType.UPDATE_ADDRESS,
      ShipmentOperationType.SWITCH_PAYMENT_MODE,
      ShipmentOperationType.CONFIRM_RTO,
      ShipmentOperationType.OPT_OUT,
    ]),
  maxReminders: z.number().int().min(0).max(1).default(1),
});

export function resolveBrandAgentConfig(
  brandId: string,
  override?: Partial<BrandAgentConfig> | null
): BrandAgentConfig {
  if (override?.brandId && override.brandId !== brandId) {
    throw new Error(
      `Brand configuration mismatch: expected '${brandId}', received '${override.brandId}'.`
    );
  }

  const parsed = brandAgentConfigSchema.safeParse({
    ...override,
    brandId,
  });

  if (!parsed.success) {
    throw new Error(
      `Invalid brand agent configuration for '${brandId}': ${parsed.error.issues[0]?.message ?? "invalid"}`
    );
  }

  return parsed.data;
}

export function isLanguageSupportedByBrand(
  language: AgentLanguage,
  config: BrandAgentConfig
): boolean {
  return config.supportedLanguages.includes(language);
}
