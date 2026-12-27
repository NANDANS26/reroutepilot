import { randomUUID } from "node:crypto";
import { JobType } from "@prisma/client";
import { logger } from "../../config/logger";
import type { JobRepository } from "./jobs.repository";
import type { WorkerMetricsSnapshot } from "./jobs.types";
import { isRetryableJobError, type ReminderService } from "./reminder.service";

export interface BackgroundWorkerConfig {
  pollIntervalMs: number;
  concurrency: number;
  leaseDurationMs: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  outcomeSync?: {
    intervalMs: number;
    runSync: () => Promise<void>;
  };
}

export class BackgroundJobWorker {
  private readonly workerId: string;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private timer: NodeJS.Timeout | null = null;
  private outcomeSyncTimer: NodeJS.Timeout | null = null;
  private outcomeSyncInFlight: Promise<void> | null = null;
  private running = false;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly metrics: WorkerMetricsSnapshot = {
    jobsScheduled: 0,
    jobsClaimed: 0,
    jobsCompleted: 0,
    jobsFailed: 0,
    jobsRetried: 0,
    jobsRecovered: 0,
    remindersSent: 0,
    remindersSuppressed: 0,
    duplicateJobsPrevented: 0,
    optOutSuppressions: 0,
  };

  constructor(
    private readonly repository: JobRepository,
    private readonly reminderService: ReminderService,
    private readonly config: BackgroundWorkerConfig
  ) {
    this.workerId = `worker_${randomUUID().slice(0, 8)}`;
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? 1_000;
    this.retryMaxDelayMs = config.retryMaxDelayMs ?? 60_000;
  }

  getMetrics(): WorkerMetricsSnapshot {
    return { ...this.metrics };
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    logger.info(
      {
        workerId: this.workerId,
        pollIntervalMs: this.config.pollIntervalMs,
        concurrency: this.config.concurrency,
        leaseDurationMs: this.config.leaseDurationMs,
      },
      "background_worker_started"
    );
    this.scheduleNextTick(0);
    if (this.config.outcomeSync) {
      this.scheduleNextOutcomeSync(0);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.outcomeSyncTimer) {
      clearTimeout(this.outcomeSyncTimer);
      this.outcomeSyncTimer = null;
    }
    if (this.outcomeSyncInFlight) {
      await Promise.allSettled([this.outcomeSyncInFlight]);
    }
    if (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
    logger.info({ workerId: this.workerId, metrics: this.metrics }, "background_worker_stopped");
  }

  private scheduleNextOutcomeSync(delayMs: number): void {
    if (!this.running || !this.config.outcomeSync) return;
    const syncCfg = this.config.outcomeSync;
    this.outcomeSyncTimer = setTimeout(() => {
      if (!this.running) return;
      if (!this.outcomeSyncInFlight) {
        this.outcomeSyncInFlight = syncCfg
          .runSync()
          .catch((err) => {
            logger.warn(
              { err: err instanceof Error ? err.message : "unknown" },
              "background_outcome_sync_error"
            );
          })
          .finally(() => {
            this.outcomeSyncInFlight = null;
            if (this.running) {
              this.scheduleNextOutcomeSync(syncCfg.intervalMs);
            }
          });
      }
    }, delayMs);
    this.outcomeSyncTimer.unref();
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.tick().finally(() => {
        if (this.running) {
          this.scheduleNextTick(this.config.pollIntervalMs);
        }
      });
    }, delayMs);
    this.timer.unref();
  }

  async tick(now: Date = new Date()): Promise<number> {
    const availableSlots = Math.max(0, this.config.concurrency - this.inFlight.size);
    if (availableSlots === 0) {
      return 0;
    }

    let claimedCount = 0;
    const promises: Promise<void>[] = [];

    for (let i = 0; i < availableSlots; i += 1) {
      const claimToken = `${this.workerId}_${randomUUID()}`;
      const claimed = await this.repository.claimNextDueJob(
        claimToken,
        this.config.leaseDurationMs,
        now
      );
      if (!claimed) {
        break;
      }

      claimedCount += 1;
      this.metrics.jobsClaimed += 1;
      if (claimed.recoveredFromExpiredLease) {
        this.metrics.jobsRecovered += 1;
      }

      const task = this.executeClaimedJob(claimed.job, claimed.claimToken, now).finally(() => {
        this.inFlight.delete(task);
      });
      this.inFlight.add(task);
      promises.push(task);
    }

    if (promises.length > 0) {
      await Promise.allSettled(promises);
    }

    return claimedCount;
  }

  private computeRetryDelayMs(attemptCount: number): number {
    const exp = Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * Math.pow(2, attemptCount - 1));
    const jitter = (Math.random() * 0.5 - 0.25) * exp;
    return Math.max(100, Math.min(this.retryMaxDelayMs, Math.round(exp + jitter)));
  }

  private async executeClaimedJob(
    job: Awaited<ReturnType<JobRepository["claimNextDueJob"]>> extends infer R
      ? R extends { job: infer J }
        ? J
        : never
      : never,
    claimToken: string,
    now: Date
  ): Promise<void> {
    const startedAt = Date.now();

    try {
      if (job.jobType === JobType.NDR_REMINDER) {
        const res = await this.reminderService.processReminderJob(job, claimToken);
        if (res.outcome === "SENT" || res.outcome === "RECONCILED") {
          this.metrics.jobsCompleted += 1;
          this.metrics.remindersSent += 1;
        } else if (res.outcome === "SUPPRESSED") {
          this.metrics.remindersSuppressed += 1;
          if (res.reason === "CUSTOMER_OPTED_OUT") {
            this.metrics.optOutSuppressions += 1;
          }
        }
        logger.info(
          {
            workerId: this.workerId,
            jobId: job.id,
            conversationId: job.conversationId,
            jobType: job.jobType,
            outcome: res.outcome,
            reason: res.reason,
            latencyMs: Date.now() - startedAt,
          },
          "background_job_processed"
        );
        return;
      }

      await this.repository.completeJob(job.id, claimToken, null, now);
      this.metrics.jobsCompleted += 1;
    } catch (error) {
      const { retryable, errorCode } = isRetryableJobError(error);
      const canRetry = retryable && job.attemptCount < job.maxAttempts;

      if (canRetry) {
        const delayMs = this.computeRetryDelayMs(job.attemptCount);
        const nextAt = new Date(Date.now() + delayMs);
        await this.repository.rescheduleForRetry(job.id, claimToken, nextAt, errorCode);
        this.metrics.jobsRetried += 1;
      } else {
        await this.repository.failJobPermanently(job.id, claimToken, errorCode);
        this.metrics.jobsFailed += 1;
      }

      logger.warn(
        {
          workerId: this.workerId,
          jobId: job.id,
          conversationId: job.conversationId,
          jobType: job.jobType,
          attemptCount: job.attemptCount,
          maxAttempts: job.maxAttempts,
          errorCode,
          willRetry: canRetry,
          latencyMs: Date.now() - startedAt,
        },
        "background_job_error"
      );
    }
  }
}
