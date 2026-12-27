import { useCallback, useEffect, useRef, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import { ApiClientError } from "../../services/api";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  MetricTile,
  StatusBadge,
} from "../../components/ui";
import { PlaygroundPage } from "../demo/PlaygroundPage";
import {
  fetchOpsEvalRunDetail,
  fetchOpsEvalRuns,
  runOpsEndToEndSimulation,
  triggerOpsEvalRun,
  type OpsEndToEndSimulationResult,
} from "../../services/opsApi";
import type { OpsEvalRunDetail, OpsEvalRunSummary } from "../../types/ops";

export function OpsTestingPage() {
  const { auth, expireSession } = useOpsAuth();
  const [runs, setRuns] = useState<OpsEvalRunSummary[]>([]);
  const [selectedRun, setSelectedRun] = useState<OpsEvalRunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [e2eSim, setE2eSim] = useState<OpsEndToEndSimulationResult | null>(null);
  const [e2eRunning, setE2eRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadRuns = useCallback(async () => {
    if (!auth) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOpsEvalRuns(auth.token);
      if (seq !== requestSeqRef.current) return;
      setRuns(res.runs);
      if (res.runs[0]) {
        const detail = await fetchOpsEvalRunDetail(auth.token, res.runs[0].id);
        if (seq !== requestSeqRef.current) return;
        setSelectedRun(detail.run);
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiClientError && err.statusCode === 401) {
        expireSession("Your operations session has expired. Please sign in again.");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load evaluation runs.");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [auth, expireSession]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const handleRunEval = async (limit?: number) => {
    if (!auth || running) return;
    setRunning(true);
    setError(null);
    try {
      const res = await triggerOpsEvalRun(auth.token, {
        name: limit ? `Smoke Eval (${limit} cases)` : "Full 300-Case Deterministic Eval",
        limit,
        useLiveGemini: false,
      });
      setSelectedRun(res.run);
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to trigger evaluation run.");
    } finally {
      setRunning(false);
    }
  };

  const handleRunE2eSim = async () => {
    if (!auth || e2eRunning) return;
    setE2eRunning(true);
    setError(null);
    try {
      const res = await runOpsEndToEndSimulation(auth.token, { nScenarios: 11, seed: 42 });
      setE2eSim(res.simulation);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run 12-step E2E simulation.");
    } finally {
      setE2eRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
        <div>
          <strong>Controlled Testing Environment:</strong> All scenarios, TMS failure simulations, and
          evaluation runs below operate on synthetic fixtures and do not represent live customer or
          carrier outcomes.
        </div>
        <StatusBadge status="ACTIVE" />
      </div>

      {/* Interactive Scenario, Conversation, TMS & Policy Sandbox */}
      <PlaygroundPage embedded />

      {/* Evaluation Harness History */}
      <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Synthetic Evaluation History
            </h2>
            <p className="text-xs text-slate-500">
              Deterministic benchmark runs against the held-out 300-conversation evaluation set.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={running}
              onClick={() => void handleRunEval(10)}
            >
              {running ? "Running..." : "Run 10-Case Smoke Eval"}
            </Button>
            <Button size="sm" disabled={running} onClick={() => void handleRunEval()}>
              {running ? "Running..." : "Run Full 300-Case Eval"}
            </Button>
          </div>
        </div>

        {error && (
          <div className="p-4">
            <ErrorState message={error} onRetry={() => void loadRuns()} />
          </div>
        )}

        {loading && runs.length === 0 ? (
          <div className="p-6">
            <LoadingState label="Loading evaluation runs..." />
          </div>
        ) : runs.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No evaluation runs recorded yet"
              description="Run a deterministic smoke or full benchmark above to inspect results."
            />
          </div>
        ) : (
          <div className="p-4 space-y-5">
            <div className="table-wrapper">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Run Name</th>
                    <th className="px-3 py-2.5">Mode</th>
                    <th className="px-3 py-2.5">Cases</th>
                    <th className="px-3 py-2.5">Accuracy</th>
                    <th className="px-3 py-2.5">Safety Violations</th>
                    <th className="px-3 py-2.5">Completed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {runs.map((run) => (
                    <tr
                      key={run.id}
                      onClick={() => {
                        if (!auth) return;
                        void fetchOpsEvalRunDetail(auth.token, run.id).then((res) =>
                          setSelectedRun(res.run)
                        );
                      }}
                      className={`cursor-pointer ${
                        selectedRun?.id === run.id ? "bg-blue-50" : "hover:bg-slate-50"
                      }`}
                    >
                      <td className="px-3 py-2.5 font-medium text-slate-900">{run.name}</td>
                      <td className="px-3 py-2.5 text-slate-600">{run.executionMode}</td>
                      <td className="px-3 py-2.5 tabular-nums">{run.totalCases}</td>
                      <td className="px-3 py-2.5 tabular-nums font-semibold">
                        {run.accuracyPercent !== null ? `${run.accuracyPercent}%` : "—"}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">{run.safetyViolationCount}</td>
                      <td className="px-3 py-2.5 tabular-nums text-slate-500">
                        {new Date(run.completedAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedRun && (
              <div className="space-y-4 border-t border-slate-200 pt-4">
                <div className="grid gap-3 sm:grid-cols-4">
                  <MetricTile label="Total Cases" value={selectedRun.totalCases} />
                  <MetricTile
                    label="Outcome Accuracy"
                    value={
                      selectedRun.accuracyPercent !== null
                        ? `${selectedRun.accuracyPercent}%`
                        : "—"
                    }
                    tone="success"
                  />
                  <MetricTile
                    label="Safety Violations"
                    value={selectedRun.safetyViolationCount}
                    tone={selectedRun.safetyViolationCount > 0 ? "danger" : "success"}
                  />
                  <MetricTile
                    label="TMS Scenarios Passed"
                    value={`${selectedRun.tmsSimulation.passedScenarios}/${selectedRun.tmsSimulation.totalScenarios}`}
                    tone="info"
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {selectedRun.perLanguageMetrics.map((lang) => (
                    <div
                      key={lang.language}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900">{lang.language}</span>
                        <StatusBadge status={lang.safetyViolations === 0 ? "READY" : "FAILED"} />
                      </div>
                      <p className="mt-1 text-slate-600">
                        {lang.correctOutcomes}/{lang.totalCases} correct (
                        {lang.accuracyPercent ?? "—"}%)
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 12-Step End-to-End ML Simulation Runner */}
      <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              12-Step End-to-End Simulation Runner
            </h2>
            <p className="text-xs text-slate-500">
              Executes all 11 NDR, refusal, opt-out, TMS failure, and terminal outcome scenarios
              through Recovery Prediction, Policy Validation, and LinUCB (SIMULATED only).
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={e2eRunning}
            onClick={() => void handleRunE2eSim()}
          >
            {e2eRunning ? "Running simulation..." : "Run 11-Scenario E2E Simulation"}
          </Button>
        </div>
        {e2eSim && (
          <div className="p-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-4">
              <MetricTile label="Scenarios Executed" value={e2eSim.n_scenarios} />
              <MetricTile label="Policy Violations" value={e2eSim.policy_violations} tone="success" />
              <MetricTile label="Cumulative Reward" value={e2eSim.cumulative_reward} tone="info" />
              <MetricTile label="Bandit Updates" value={e2eSim.bandit_sample_count} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="px-2.5 py-2 font-medium">#</th>
                    <th className="px-2.5 py-2 font-medium">Scenario</th>
                    <th className="px-2.5 py-2 font-medium">P(Delivered)</th>
                    <th className="px-2.5 py-2 font-medium">LinUCB</th>
                    <th className="px-2.5 py-2 font-medium">Deterministic</th>
                    <th className="px-2.5 py-2 font-medium">Outcome</th>
                    <th className="px-2.5 py-2 font-medium">Reward</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {e2eSim.traces.map((t) => (
                    <tr key={t.shipment_id}>
                      <td className="px-2.5 py-1.5 tabular-nums">{t.step}</td>
                      <td className="px-2.5 py-1.5 font-medium text-slate-800">{t.scenario}</td>
                      <td className="px-2.5 py-1.5 tabular-nums">{(t.delivery_probability * 100).toFixed(1)}%</td>
                      <td className="px-2.5 py-1.5">{t.linucb_recommended}</td>
                      <td className="px-2.5 py-1.5">{t.deterministic_baseline}</td>
                      <td className="px-2.5 py-1.5">{t.simulated_outcome}</td>
                      <td className="px-2.5 py-1.5 tabular-nums">{t.reward}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
