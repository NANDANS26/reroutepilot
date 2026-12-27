import type { EvalCostMetrics } from "./eval.types";

export interface ModelPricingRate {
  inputPer1MTokensUsd: number;
  outputPer1MTokensUsd: number;
}

/**
 * Configurable model pricing table (USD per 1M tokens).
 * Used only when real token usage metadata is reported by the LLM provider.
 */
export const DEFAULT_MODEL_PRICING_USD: Record<string, ModelPricingRate> = {
  // Official Google AI Studio standard paid-tier rates (https://ai.google.dev/gemini-api/docs/pricing, checked 2026-12-23)
  "gemini-3.5-flash-lite": { inputPer1MTokensUsd: 0.30, outputPer1MTokensUsd: 2.50 },
  "gemini-2.5-flash": { inputPer1MTokensUsd: 0.15, outputPer1MTokensUsd: 0.60 },
  "gemini-2.0-flash": { inputPer1MTokensUsd: 0.10, outputPer1MTokensUsd: 0.40 },
  "gemini-2.5-pro": { inputPer1MTokensUsd: 1.25, outputPer1MTokensUsd: 10.0 },
};

export function computeEvalCostMetrics(params: {
  modelName: string;
  executionMode: "deterministic_mock" | "live_gemini";
  llmRequests: number;
  inputTokens: number;
  outputTokens: number;
  usageMeasuredCount: number;
  rescuedShipmentsVerified: number;
  scheduledOrUpdatedActions: number;
  pricingTable?: Record<string, ModelPricingRate>;
}): EvalCostMetrics {
  const table = params.pricingTable ?? DEFAULT_MODEL_PRICING_USD;
  const rate = table[params.modelName];

  if (params.executionMode === "deterministic_mock" && params.usageMeasuredCount === 0) {
    return {
      modelName: params.modelName,
      executionMode: params.executionMode,
      costBasis: "unavailable",
      currency: "USD",
      llmRequests: params.llmRequests,
      inputTokens: 0,
      outputTokens: 0,
      totalLlmCostUsd: null,
      rescuedShipmentsVerified: params.rescuedShipmentsVerified,
      scheduledOrUpdatedActions: params.scheduledOrUpdatedActions,
      costPerVerifiedRescuedShipmentUsd: null,
      costPerScheduledActionUsd: null,
      notes:
        "Deterministic mock LLM evaluation: no live Gemini API token billing occurred. Run with live GEMINI_API_KEY to measure actual token costs.",
    };
  }

  if (!rate || params.usageMeasuredCount === 0) {
    return {
      modelName: params.modelName,
      executionMode: params.executionMode,
      costBasis: "unavailable",
      currency: "USD",
      llmRequests: params.llmRequests,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      totalLlmCostUsd: null,
      rescuedShipmentsVerified: params.rescuedShipmentsVerified,
      scheduledOrUpdatedActions: params.scheduledOrUpdatedActions,
      costPerVerifiedRescuedShipmentUsd: null,
      costPerScheduledActionUsd: null,
      notes: rate
        ? "Provider did not return token usage metadata; cost cannot be measured."
        : `No pricing configured for model '${params.modelName}'.`,
    };
  }

  const totalCost =
    (params.inputTokens / 1_000_000) * rate.inputPer1MTokensUsd +
    (params.outputTokens / 1_000_000) * rate.outputPer1MTokensUsd;
  const roundedTotal = Number(totalCost.toFixed(6));

  return {
    modelName: params.modelName,
    executionMode: params.executionMode,
    costBasis:
      params.usageMeasuredCount === params.llmRequests ? "measured" : "estimated",
    currency: "USD",
    llmRequests: params.llmRequests,
    inputTokens: params.inputTokens,
    outputTokens: params.outputTokens,
    totalLlmCostUsd: roundedTotal,
    rescuedShipmentsVerified: params.rescuedShipmentsVerified,
    scheduledOrUpdatedActions: params.scheduledOrUpdatedActions,
    costPerVerifiedRescuedShipmentUsd:
      params.rescuedShipmentsVerified > 0
        ? Number((roundedTotal / params.rescuedShipmentsVerified).toFixed(6))
        : null,
    costPerScheduledActionUsd:
      params.scheduledOrUpdatedActions > 0
        ? Number((roundedTotal / params.scheduledOrUpdatedActions).toFixed(6))
        : null,
    notes:
      "Verified rescued shipments count physically delivered shipments separately from scheduled/updated TMS actions.",
  };
}
