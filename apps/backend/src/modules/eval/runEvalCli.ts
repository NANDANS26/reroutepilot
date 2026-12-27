import { env } from "../../config/env";
import { runEvaluationHarness } from "./eval.runner";

async function main(): Promise<void> {
  const useLiveGemini = process.argv.includes("--live-gemini");
  const summary = await runEvaluationHarness({
    datasetPath: env.EVAL_DATASET_PATH,
    geminiApiKey: env.GEMINI_API_KEY,
    geminiModel: env.GEMINI_MODEL,
    useLiveGemini,
  });

  // Print PII-free evaluation report
  const { results, ...overview } = summary;
  const sampleFailures = results
    .filter((r) => !r.outcomeCorrect)
    .slice(0, 15)
    .map((r) => ({
      externalCaseId: r.externalCaseId,
      expectedOutcome: r.expectedOutcome,
      actualOutcome: r.actualOutcome,
      expectedLanguage: r.expectedLanguage,
      failureReason: r.failureReason,
    }));

  console.log(
    JSON.stringify(
      {
        ...overview,
        sampleFailures,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("Evaluation failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
