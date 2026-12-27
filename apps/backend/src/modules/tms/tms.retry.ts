import { TmsError } from "./tms.errors";

export interface RetryPolicyOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio?: number;
  random?: () => number;
}

export interface RetryDecision {
  shouldRetry: boolean;
  delayMs: number;
  reason: string;
}

export class TmsRetryPolicy {
  public readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitterRatio: number;
  private readonly random: () => number;

  constructor(options: RetryPolicyOptions) {
    this.maxAttempts = Math.max(1, options.maxAttempts);
    this.baseDelayMs = Math.max(0, options.baseDelayMs);
    this.maxDelayMs = Math.max(this.baseDelayMs, options.maxDelayMs);
    this.jitterRatio = options.jitterRatio ?? 0.25;
    this.random = options.random ?? Math.random;
  }

  evaluate(
    error: unknown,
    attempt: number,
    options: { isWrite: boolean; retryOnAmbiguousFailure: boolean }
  ): RetryDecision {
    if (attempt >= this.maxAttempts) {
      return { shouldRetry: false, delayMs: 0, reason: "max_attempts_reached" };
    }

    if (!(error instanceof TmsError)) {
      return { shouldRetry: false, delayMs: 0, reason: "non_tms_error" };
    }

    if (!error.retryable) {
      return { shouldRetry: false, delayMs: 0, reason: `non_retryable_${error.code}` };
    }

    // Protect write operations from blind retries when outcome may already have committed.
    if (options.isWrite && error.outcomeUnknown && !options.retryOnAmbiguousFailure) {
      return { shouldRetry: false, delayMs: 0, reason: "write_outcome_unknown" };
    }

    const delayMs = this.computeDelayMs(attempt, error.retryAfterMs);
    return {
      shouldRetry: true,
      delayMs,
      reason: error.retryAfterMs !== undefined ? "retry_after_header" : `retryable_${error.code}`,
    };
  }

  computeDelayMs(attempt: number, retryAfterMs?: number): number {
    if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
      return Math.min(this.maxDelayMs, Math.ceil(retryAfterMs));
    }

    const exponential = Math.min(this.maxDelayMs, this.baseDelayMs * Math.pow(2, attempt - 1));
    const jitterSpan = exponential * this.jitterRatio;
    const jitter = (this.random() * 2 - 1) * jitterSpan;
    return Math.max(0, Math.min(this.maxDelayMs, Math.round(exponential + jitter)));
  }
}
