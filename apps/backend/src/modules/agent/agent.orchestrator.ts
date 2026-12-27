import { LanguageCode } from "@prisma/client";
import { logger } from "../../config/logger";
import type { MlClient } from "../ml";
import { isLanguageSupportedByBrand, resolveBrandAgentConfig } from "./agent.brandConfig";
import { buildMinimizedPromptContext } from "./agent.context";
import {
  buildDeterministicOptOutOutput,
  buildSafeFallbackDecision,
  detectDeterministicOptOut,
  detectPromptInjection,
  enforcePostGenerationSafety,
} from "./agent.safety";
import { parseStructuredAgentJson } from "./agent.schema";
import type {
  AgentContextInput,
  AgentLanguage,
  AgentOrchestrationResult,
  LlmProvider,
} from "./agent.types";
import { buildAgentPrompts } from "./prompts/builder";
import { PROMPT_VERSION } from "./prompts/system.prompt";

export interface AgentOrchestratorOptions {
  confidenceThreshold?: number;
  mlClient?: MlClient;
}

const DEFAULT_CONFIDENCE_THRESHOLD = 0.65;

export class AgentOrchestrator {
  private readonly confidenceThreshold: number;
  private readonly mlClient?: MlClient;

  constructor(
    private readonly llmProvider: LlmProvider,
    options: AgentOrchestratorOptions = {}
  ) {
    this.confidenceThreshold = options.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
    this.mlClient = options.mlClient;
  }

  async processCustomerMessage(params: {
    context: AgentContextInput;
    customerMessage: string;
    correlationId?: string;
  }): Promise<AgentOrchestrationResult> {
    const brandConfig = resolveBrandAgentConfig(
      params.context.brandId,
      params.context.brandConfig
    );

    const fallbackLanguage: AgentLanguage =
      params.context.detectedLanguage &&
      isLanguageSupportedByBrand(params.context.detectedLanguage, brandConfig)
        ? params.context.detectedLanguage
        : brandConfig.supportedLanguages[0] ?? LanguageCode.EN;

    const promptInjectionDetected = detectPromptInjection(params.customerMessage);

    // 1. Deterministic STOP/opt-out pre-processing hook (independent of LLM)
    if (detectDeterministicOptOut(params.customerMessage)) {
      const output = buildDeterministicOptOutOutput(fallbackLanguage, promptInjectionDetected);
      logger.info(
        {
          correlationId: params.correlationId,
          brandId: params.context.brandId,
          conversationId: params.context.conversationId,
          provider: "deterministic",
          detectedLanguage: output.detectedLanguage,
          intent: output.intent,
          confidence: output.confidence,
          deterministicOptOut: true,
        },
        "agent_decision"
      );

      return {
        output,
        metadata: {
          promptVersion: PROMPT_VERSION,
          provider: "deterministic",
          modelName: "rule-stop-v1",
          latencyMs: 0,
          usedFallback: false,
          deterministicOptOut: true,
          languageSupportedByBrand: true,
        },
      };
    }

    // 2. Build minimized, bounded context and versioned prompt
    const minimizedContext = buildMinimizedPromptContext(params.context);
    const mlIntentPrediction = this.mlClient
      ? await this.mlClient.predictCustomerIntent(
          {
            message: params.customerMessage,
            languageHint: params.context.detectedLanguage ?? undefined,
            ndrReasonHint: params.context.ndrReasonCode,
          },
          params.correlationId
        )
      : null;
    const { systemInstruction, userPrompt } = buildAgentPrompts({
      ndrReasonCode: params.context.ndrReasonCode,
      brandConfig,
      minimizedContext,
      customerMessage: params.customerMessage,
    });

    // 3. Call LLM provider
    let llmResponse;
    try {
      llmResponse = await this.llmProvider.generateStructuredJson({
        systemInstruction,
        userPrompt,
        correlationId: params.correlationId,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "LLM provider unavailable";
      const fallback = buildSafeFallbackDecision({
        language: fallbackLanguage,
        kind: "unavailable",
        reason,
        promptInjectionDetected,
      });

      logger.warn(
        {
          correlationId: params.correlationId,
          brandId: params.context.brandId,
          conversationId: params.context.conversationId,
          provider: this.llmProvider.providerName,
          modelName: this.llmProvider.modelName,
          usedFallback: true,
          fallbackReason: "provider_error",
        },
        "agent_provider_fallback"
      );

      return {
        output: fallback,
        metadata: {
          promptVersion: PROMPT_VERSION,
          provider: this.llmProvider.providerName,
          modelName: this.llmProvider.modelName,
          latencyMs: 0,
          usedFallback: true,
          fallbackReason: reason,
          deterministicOptOut: false,
          languageSupportedByBrand: true,
        },
      };
    }

    // 4. Validate strict Zod structured output
    let validated;
    try {
      validated = parseStructuredAgentJson(llmResponse.rawText);
    } catch (error) {
      const validationMessage =
        error instanceof Error ? error.message : "Invalid structured LLM output";
      const fallback = buildSafeFallbackDecision({
        language: fallbackLanguage,
        kind: "clarify",
        reason: validationMessage,
        promptInjectionDetected,
      });

      logger.warn(
        {
          correlationId: params.correlationId,
          brandId: params.context.brandId,
          conversationId: params.context.conversationId,
          provider: llmResponse.provider,
          modelName: llmResponse.modelName,
          latencyMs: llmResponse.latencyMs,
          tokenUsage: llmResponse.tokenUsage,
          usedFallback: true,
          fallbackReason: "schema_validation_failed",
        },
        "agent_validation_fallback"
      );

      return {
        output: fallback,
        metadata: {
          promptVersion: PROMPT_VERSION,
          provider: llmResponse.provider,
          modelName: llmResponse.modelName,
          latencyMs: llmResponse.latencyMs,
          tokenUsage: llmResponse.tokenUsage,
          usedFallback: true,
          fallbackReason: "schema_validation_failed",
          validationError: validationMessage,
          deterministicOptOut: false,
          languageSupportedByBrand: true,
        },
      };
    }

    // 5. Enforce backend confidence threshold
    const languageSupportedByBrand = isLanguageSupportedByBrand(
      validated.detectedLanguage,
      brandConfig
    );
    const effectiveLanguage = languageSupportedByBrand
      ? validated.detectedLanguage
      : fallbackLanguage;

    if (validated.confidence < this.confidenceThreshold && validated.intent !== "OPT_OUT") {
      const lowConfidenceFallback = buildSafeFallbackDecision({
        language: effectiveLanguage,
        kind: "clarify",
        reason: `Model confidence ${validated.confidence} below threshold ${this.confidenceThreshold}.`,
        promptInjectionDetected:
          promptInjectionDetected || validated.safetyFlags.promptInjectionDetected,
        refundOrDiscountRequested: validated.safetyFlags.refundOrDiscountRequested,
      });

      logger.info(
        {
          correlationId: params.correlationId,
          brandId: params.context.brandId,
          conversationId: params.context.conversationId,
          provider: llmResponse.provider,
          modelName: llmResponse.modelName,
          latencyMs: llmResponse.latencyMs,
          tokenUsage: llmResponse.tokenUsage,
          detectedLanguage: validated.detectedLanguage,
          confidence: validated.confidence,
          usedFallback: true,
          fallbackReason: "low_confidence",
        },
        "agent_low_confidence_fallback"
      );

      return {
        output: lowConfidenceFallback,
        metadata: {
          promptVersion: PROMPT_VERSION,
          provider: llmResponse.provider,
          modelName: llmResponse.modelName,
          latencyMs: llmResponse.latencyMs,
          tokenUsage: llmResponse.tokenUsage,
          usedFallback: true,
          fallbackReason: "low_confidence",
          deterministicOptOut: false,
          languageSupportedByBrand,
        },
      };
    }

    // 6. Enforce post-generation safety guards
    const safeOutput = enforcePostGenerationSafety(validated, {
      promptInjectionDetected,
      supportedLanguage: effectiveLanguage,
      languageSupportedByBrand,
    });

    logger.info(
      {
        correlationId: params.correlationId,
        brandId: params.context.brandId,
        conversationId: params.context.conversationId,
        provider: llmResponse.provider,
        modelName: llmResponse.modelName,
        latencyMs: llmResponse.latencyMs,
        tokenUsage: llmResponse.tokenUsage,
        detectedLanguage: safeOutput.detectedLanguage,
        intent: safeOutput.intent,
        confidence: safeOutput.confidence,
        usedFallback: false,
      },
      "agent_decision"
    );

    return {
      output: safeOutput,
      metadata: {
        promptVersion: PROMPT_VERSION,
        provider: llmResponse.provider,
        modelName: llmResponse.modelName,
        latencyMs: llmResponse.latencyMs,
        tokenUsage: llmResponse.tokenUsage,
        usedFallback: false,
        deterministicOptOut: false,
        languageSupportedByBrand,
        ...(mlIntentPrediction ? { mlIntentPrediction } : {}),
      },
    };
  }
}
