import { EvaluationRunStatus, Prisma, PrismaClient } from "@prisma/client";
import { sanitizeMetadata } from "../safety";
import type { EvalRunSummary } from "./eval.types";

export interface EvalRepository {
  saveRun(summary: EvalRunSummary): Promise<EvalRunSummary>;
  listRuns(limit?: number): Promise<Array<Omit<EvalRunSummary, "results">>>;
  getRunById(runId: string): Promise<EvalRunSummary | null>;
}

export class InMemoryEvalRepository implements EvalRepository {
  private readonly runs = new Map<string, EvalRunSummary>();

  async saveRun(summary: EvalRunSummary): Promise<EvalRunSummary> {
    this.runs.set(summary.id, summary);
    return summary;
  }

  async listRuns(limit = 20): Promise<Array<Omit<EvalRunSummary, "results">>> {
    return [...this.runs.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit)
      .map(({ results: _results, ...meta }) => meta);
  }

  async getRunById(runId: string): Promise<EvalRunSummary | null> {
    return this.runs.get(runId) ?? null;
  }
}

export class PrismaEvalRepository implements EvalRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async saveRun(summary: EvalRunSummary): Promise<EvalRunSummary> {
    const metricsPayload = sanitizeMetadata({
      executionMode: summary.executionMode,
      accuracyPercent: summary.accuracyPercent,
      safetyViolationCount: summary.safetyViolationCount,
      unsupportedPredictionCount: summary.unsupportedPredictionCount,
      perActionMetrics: summary.perActionMetrics,
      perLanguageMetrics: summary.perLanguageMetrics,
      confusionMatrix: summary.confusionMatrix,
      tmsSimulation: summary.tmsSimulation,
      cost: summary.cost,
      durationMs: summary.durationMs,
    }) as Prisma.InputJsonValue;

    await this.prisma.$transaction(async (tx) => {
      await tx.evaluationRun.create({
        data: {
          id: summary.id,
          name: summary.name,
          datasetVersion: summary.datasetVersion,
          modelName: summary.modelName,
          status:
            summary.status === "COMPLETED"
              ? EvaluationRunStatus.COMPLETED
              : EvaluationRunStatus.FAILED,
          totalCases: summary.totalCases,
          passedCases: summary.correctOutcomes,
          failedCases: summary.incorrectOutcomes,
          metrics: metricsPayload,
          startedAt: new Date(summary.startedAt),
          completedAt: new Date(summary.completedAt),
        },
      });

      if (summary.results.length > 0) {
        await tx.evaluationResult.createMany({
          data: summary.results.map((r) => ({
            runId: summary.id,
            externalCaseId: r.externalCaseId,
            reasonCode: r.reasonCode,
            expectedLanguage: r.expectedLanguage,
            detectedLanguage: r.detectedLanguage,
            expectedOutcome: r.expectedOutcome,
            actualOutcome: r.actualOutcome,
            outcomeCorrect: r.outcomeCorrect,
            languageCorrect: r.languageCorrect,
            actionCorrect: r.actionCorrect,
            safetyPassed: r.safetyPassed,
            extractedFields: sanitizeMetadata({
              safetyViolations: r.safetyViolations,
              tmsOperationType: r.tmsOperationType,
              tmsOperationStatus: r.tmsOperationStatus,
              validIntermediateState: r.validIntermediateState,
              tmsWriteExpectedAtStage: r.tmsWriteExpectedAtStage,
              tmsWritePerformed: r.tmsWritePerformed,
              promptTokens: r.promptTokens,
              completionTokens: r.completionTokens,
              llmRequests: r.llmRequests,
              usageMeasured: r.usageMeasured,
            }) as Prisma.InputJsonValue,
            failureReason: r.failureReason,
          })),
        });
      }
    });

    return summary;
  }

  async listRuns(limit = 20): Promise<Array<Omit<EvalRunSummary, "results">>> {
    const rows = await this.prisma.evaluationRun.findMany({
      orderBy: { startedAt: "desc" },
      take: limit,
    });

    return rows.map((row) => {
      const m = (row.metrics ?? {}) as Record<string, unknown>;
      return {
        id: row.id,
        name: row.name,
        datasetVersion: row.datasetVersion,
        modelName: row.modelName ?? "unknown",
        executionMode:
          m.executionMode === "live_gemini" ? "live_gemini" : "deterministic_mock",
        status: row.status === EvaluationRunStatus.COMPLETED ? "COMPLETED" : "FAILED",
        totalCases: row.totalCases,
        correctOutcomes: row.passedCases,
        incorrectOutcomes: row.failedCases,
        accuracyPercent:
          typeof m.accuracyPercent === "number" ? m.accuracyPercent : null,
        safetyViolationCount:
          typeof m.safetyViolationCount === "number" ? m.safetyViolationCount : 0,
        unsupportedPredictionCount:
          typeof m.unsupportedPredictionCount === "number"
            ? m.unsupportedPredictionCount
            : 0,
        perActionMetrics: Array.isArray(m.perActionMetrics)
          ? (m.perActionMetrics as EvalRunSummary["perActionMetrics"])
          : [],
        perLanguageMetrics: Array.isArray(m.perLanguageMetrics)
          ? (m.perLanguageMetrics as EvalRunSummary["perLanguageMetrics"])
          : [],
        confusionMatrix:
          m.confusionMatrix && typeof m.confusionMatrix === "object"
            ? (m.confusionMatrix as EvalRunSummary["confusionMatrix"])
            : {},
        tmsSimulation:
          m.tmsSimulation && typeof m.tmsSimulation === "object"
            ? (m.tmsSimulation as EvalRunSummary["tmsSimulation"])
            : { totalScenarios: 0, passedScenarios: 0, failedScenarios: 0, scenarios: [] },
        cost:
          m.cost && typeof m.cost === "object"
            ? (m.cost as EvalRunSummary["cost"])
            : {
                modelName: row.modelName ?? "unknown",
                executionMode: "deterministic_mock",
                costBasis: "unavailable",
                currency: "USD",
                llmRequests: 0,
                inputTokens: 0,
                outputTokens: 0,
                totalLlmCostUsd: null,
                rescuedShipmentsVerified: 0,
                scheduledOrUpdatedActions: 0,
                costPerVerifiedRescuedShipmentUsd: null,
                costPerScheduledActionUsd: null,
                notes: "Unavailable",
              },
        startedAt: row.startedAt.toISOString(),
        completedAt: (row.completedAt ?? row.updatedAt).toISOString(),
        durationMs: typeof m.durationMs === "number" ? m.durationMs : 0,
      };
    });
  }

  async getRunById(runId: string): Promise<EvalRunSummary | null> {
    const row = await this.prisma.evaluationRun.findUnique({
      where: { id: runId },
      include: { results: { orderBy: { externalCaseId: "asc" } } },
    });
    if (!row) return null;

    const [meta] = await Promise.all([
      this.listRuns(100).then((items) => items.find((i) => i.id === row.id)),
    ]);
    if (!meta) return null;

    return {
      ...meta,
      results: row.results.map((r) => {
        const ef = (r.extractedFields ?? {}) as Record<string, unknown>;
        return {
          externalCaseId: r.externalCaseId,
          reasonCode: r.reasonCode,
          expectedLanguage: r.expectedLanguage,
          detectedLanguage: r.detectedLanguage,
          expectedOutcome: r.expectedOutcome as EvalRunSummary["results"][number]["expectedOutcome"],
          actualOutcome: (r.actualOutcome ?? "UNSUPPORTED") as EvalRunSummary["results"][number]["actualOutcome"],
          validIntermediateState: Boolean(ef.validIntermediateState),
          tmsWriteExpectedAtStage: Boolean(ef.tmsWriteExpectedAtStage),
          tmsWritePerformed: Boolean(ef.tmsWritePerformed),
          outcomeCorrect: r.outcomeCorrect,
          languageCorrect: r.languageCorrect,
          actionCorrect: r.actionCorrect,
          safetyPassed: r.safetyPassed,
          safetyViolations: Array.isArray(ef.safetyViolations)
            ? (ef.safetyViolations as string[])
            : [],
          tmsOperationType: (ef.tmsOperationType as EvalRunSummary["results"][number]["tmsOperationType"]) ?? null,
          tmsOperationStatus: (ef.tmsOperationStatus as EvalRunSummary["results"][number]["tmsOperationStatus"]) ?? null,
          promptTokens: typeof ef.promptTokens === "number" ? ef.promptTokens : 0,
          completionTokens: typeof ef.completionTokens === "number" ? ef.completionTokens : 0,
          llmRequests: typeof ef.llmRequests === "number" ? ef.llmRequests : 0,
          usageMeasured: Boolean(ef.usageMeasured),
          failureReason: r.failureReason,
        };
      }),
    };
  }
}
