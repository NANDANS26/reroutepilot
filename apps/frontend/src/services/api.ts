import type { ApiErrorResponse, ApiSuccessResponse, HealthStatus } from "../types/api";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export class ApiClientError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = "ApiClientError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export async function apiRequest<T>(
  path: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<T> {
  const { timeoutMs = 20_000, signal: externalSignal, ...fetchInit } = init ?? {};
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timedOut = false;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  if (externalSignal && controller) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...fetchInit,
      signal: controller?.signal,
      headers: {
        "Content-Type": "application/json",
        ...fetchInit?.headers,
      },
    });
  } catch (err) {
    if (timedOut) {
      throw new ApiClientError("Request timed out. Please try again.", 408, "REQUEST_TIMEOUT");
    }
    throw err;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }

  const payload = (await response.json().catch(() => null)) as
    | ApiSuccessResponse<T>
    | ApiErrorResponse
    | null;

  if (!response.ok || !payload || !payload.success) {
    const message =
      payload && !payload.success ? payload.error.message : `Request failed with status ${response.status}`;
    const code = payload && !payload.success ? payload.error.code : "REQUEST_FAILED";
    throw new ApiClientError(message, response.status, code);
  }

  return payload.data;
}

export function fetchHealthStatus(): Promise<HealthStatus> {
  return apiRequest<HealthStatus>("/api/health");
}
