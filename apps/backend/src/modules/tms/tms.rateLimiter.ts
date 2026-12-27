export interface TmsRateLimiterInterface {
  acquire(bucketKey: string, signal?: AbortSignal): Promise<void>;
  applyCooldown(bucketKey: string, delayMs: number): void;
}

export interface RateLimiterOptions {
  requestsPerMinute: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface BucketState {
  nextAvailableAtMs: number;
  cooldownUntilMs: number;
  tail: Promise<void>;
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Operation aborted."));
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Operation aborted."));
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Single-process in-memory per-key paced rate limiter.
 *
 * Spaces requests evenly (e.g. 30 req/min => 1 request every 2000ms) so waiting
 * callers do not burst when the window resets. Serializes concurrent callers
 * per bucket via an async tail promise chain.
 *
 * Limitation: Single-process only. Multi-instance deployments must swap this
 * behind TmsRateLimiterInterface for a shared store (e.g. Redis).
 */
export class InMemoryTmsRateLimiter implements TmsRateLimiterInterface {
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly buckets = new Map<string, BucketState>();

  constructor(options: RateLimiterOptions) {
    if (!Number.isFinite(options.requestsPerMinute) || options.requestsPerMinute <= 0) {
      throw new Error("requestsPerMinute must be a positive number.");
    }
    this.minIntervalMs = Math.ceil(60_000 / options.requestsPerMinute);
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  private getBucket(bucketKey: string): BucketState {
    let bucket = this.buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        nextAvailableAtMs: 0,
        cooldownUntilMs: 0,
        tail: Promise.resolve(),
      };
      this.buckets.set(bucketKey, bucket);
    }
    return bucket;
  }

  applyCooldown(bucketKey: string, delayMs: number): void {
    if (!Number.isFinite(delayMs) || delayMs <= 0) {
      return;
    }
    const bucket = this.getBucket(bucketKey);
    const until = this.now() + delayMs;
    if (until > bucket.cooldownUntilMs) {
      bucket.cooldownUntilMs = until;
    }
  }

  async acquire(bucketKey: string, signal?: AbortSignal): Promise<void> {
    const bucket = this.getBucket(bucketKey);

    const run = async () => {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("Operation aborted.");
      }

      const now = this.now();
      const targetTime = Math.max(now, bucket.nextAvailableAtMs, bucket.cooldownUntilMs);
      const waitMs = targetTime - now;

      if (waitMs > 0) {
        await this.sleep(waitMs, signal);
      }

      bucket.nextAvailableAtMs = Math.max(this.now(), targetTime) + this.minIntervalMs;
    };

    const next = bucket.tail.then(run, run);
    bucket.tail = next.catch(() => {
      // Prevent rejected callers from poisoning the queue tail.
    });
    return next;
  }
}
