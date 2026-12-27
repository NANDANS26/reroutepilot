import { defaultSleep } from "../tms";
import { AGENT_OUTPUT_GEMINI_SCHEMA } from "./agent.schema";
import type { LlmGenerateRequest, LlmGenerateResponse, LlmProvider, LlmTokenUsage } from "./agent.types";

export class LlmProviderError extends Error {
  public readonly code: string;
  public readonly statusCode?: number;
  public readonly retryable: boolean;

  constructor(
    message: string,
    code: string,
    options: { statusCode?: number; retryable?: boolean } = {}
  ) {
    super(message);
    this.name = "LlmProviderError";
    this.code = code;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable ?? false;
  }
}

export interface GeminiProviderConfig {
  apiKey: string;
  modelName?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  baseUrl?: string;
}

export interface GeminiProviderDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = "gemini-2.5-flash";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 2;
const DEFAULT_RETRY_BASE_MS = 300;

export class GeminiLlmProvider implements LlmProvider {
  public readonly providerName = "gemini";
  public readonly modelName: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: GeminiProviderConfig, deps: GeminiProviderDeps = {}) {
    if (!config.apiKey || config.apiKey.trim().length === 0) {
      throw new LlmProviderError("GEMINI_API_KEY is not configured.", "GEMINI_MISSING_KEY", {
        retryable: false,
      });
    }
    this.apiKey = config.apiKey.trim();
    this.modelName = config.modelName?.trim() || DEFAULT_MODEL;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxAttempts = Math.max(1, config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.sleep = deps.sleep ?? defaultSleep;
  }

  async generateStructuredJson(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    const endpoint = `${this.baseUrl}/models/${encodeURIComponent(this.modelName)}:generateContent`;
    const body = {
      systemInstruction: {
        parts: [{ text: request.systemInstruction }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: request.userPrompt }],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: AGENT_OUTPUT_GEMINI_SCHEMA,
        temperature: 0.1,
      },
    };

    const startedAt = Date.now();
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort(new Error(`Gemini timeout after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      try {
        const response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": this.apiKey,
            ...(request.correlationId ? { "X-Request-Id": request.correlationId } : {}),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        const rawJson = (await response.json().catch(() => null)) as Record<string, unknown> | null;

        if (!response.ok) {
          const retryable = response.status === 429 || response.status >= 500;
          throw new LlmProviderError(
            `Gemini API failed with HTTP ${response.status}.`,
            response.status === 401 || response.status === 403
              ? "GEMINI_AUTH_ERROR"
              : response.status === 429
                ? "GEMINI_RATE_LIMITED"
                : "GEMINI_HTTP_ERROR",
            { statusCode: response.status, retryable }
          );
        }

        const candidates = rawJson?.candidates as Array<{
          content?: { parts?: Array<{ text?: string }> };
        }> | undefined;

        const text = candidates?.[0]?.content?.parts?.[0]?.text;
        if (typeof text !== "string" || text.trim().length === 0) {
          throw new LlmProviderError(
            "Gemini API returned empty candidate text.",
            "GEMINI_EMPTY_RESPONSE",
            { retryable: false }
          );
        }

        const usageRaw = rawJson?.usageMetadata as Record<string, unknown> | undefined;
        const tokenUsage: LlmTokenUsage | undefined = usageRaw
          ? {
              promptTokens:
                typeof usageRaw.promptTokenCount === "number"
                  ? usageRaw.promptTokenCount
                  : undefined,
              completionTokens:
                typeof usageRaw.candidatesTokenCount === "number"
                  ? usageRaw.candidatesTokenCount
                  : undefined,
              totalTokens:
                typeof usageRaw.totalTokenCount === "number"
                  ? usageRaw.totalTokenCount
                  : undefined,
            }
          : undefined;

        return {
          provider: this.providerName,
          modelName: this.modelName,
          rawText: text.trim(),
          latencyMs: Date.now() - startedAt,
          tokenUsage,
        };
      } catch (error) {
        if (error instanceof LlmProviderError) {
          lastError = error;
        } else if (controller.signal.aborted) {
          lastError = new LlmProviderError(
            `Gemini request timed out after ${this.timeoutMs}ms.`,
            "GEMINI_TIMEOUT",
            { statusCode: 504, retryable: true }
          );
        } else {
          lastError = new LlmProviderError(
            "Network error communicating with Gemini API.",
            "GEMINI_NETWORK_ERROR",
            { statusCode: 503, retryable: true }
          );
        }

        const retryable = lastError instanceof LlmProviderError && lastError.retryable;
        if (!retryable || attempt >= this.maxAttempts) {
          throw lastError;
        }

        await this.sleep(this.retryBaseDelayMs * Math.pow(2, attempt - 1));
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError;
  }
}
