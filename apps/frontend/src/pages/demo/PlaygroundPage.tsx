import { useCallback, useEffect, useState, type FormEvent } from "react";
import { FlaskConical, RotateCcw, Send, ShieldCheck } from "lucide-react";
import {
  batchDemoBandit,
  createDemoChatSession,
  fetchDemoBanditState,
  fetchDemoJourney,
  predictDemoRecovery,
  resetDemoConversation,
  sendCustomerChatMessage,
  setDemoFailureSimulation,
  stepDemoBandit,
} from "../../services/chatApi";
import type {
  BanditSimulationState,
  BanditSimulationStepResult,
  SimRecoveryPrediction,
} from "../../types/ops";
import type {
  DemoFailureMode,
  DemoJourneyView,
  DemoScenarioId,
  LanguageCode,
} from "../../types/chat";
import { Button, ErrorState, LoadingState, formatFriendlyLabel } from "../../components/ui";

const SCENARIO_OPTIONS: Array<{ id: DemoScenarioId; label: string }> = [
  { id: "CUSTOMER_NOT_REACHABLE", label: "Customer unreachable" },
  { id: "ADDRESS_ISSUE", label: "Address issue" },
  { id: "COD_NOT_READY", label: "COD not ready" },
  { id: "FUTURE_DELIVERY_REQUESTED", label: "Future delivery request" },
  { id: "CUSTOMER_REFUSED", label: "Customer refusal" },
  { id: "OTHER", label: "Ambiguous / Other" },
];

const FAILURE_MODES: Array<{ id: DemoFailureMode; label: string }> = [
  { id: "NONE", label: "Normal dry-run TMS" },
  { id: "TMS_FAILURE", label: "Simulate TMS failure" },
  { id: "TMS_TIMEOUT", label: "Simulate TMS timeout" },
  { id: "INVALID_SLOT", label: "Simulate invalid slot" },
  { id: "ADDRESS_REJECTED", label: "Simulate address rejected" },
];

export function PlaygroundPage({ embedded = false }: { embedded?: boolean }) {
  const [scenario, setScenario] = useState<DemoScenarioId>("CUSTOMER_NOT_REACHABLE");
  const [language, setLanguage] = useState<LanguageCode>("EN");
  const [session, setSession] = useState<{ conversationId: string; accessToken: string } | null>(
    null
  );
  const [journey, setJourney] = useState<DemoJourneyView | null>(null);
  const [recoveryPred, setRecoveryPred] = useState<SimRecoveryPrediction | null>(null);
  const [banditState, setBanditState] = useState<BanditSimulationState | null>(null);
  const [lastBanditStep, setLastBanditStep] = useState<BanditSimulationStepResult | null>(null);
  const [banditBusy, setBanditBusy] = useState(false);
  const [mlError, setMlError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const startScenario = useCallback(
    async (nextScenario: DemoScenarioId, nextLanguage: LanguageCode) => {
      setLoading(true);
      setError(null);
      try {
        const created = await createDemoChatSession({
          scenario: nextScenario,
          language: nextLanguage,
        });
        const nextSession = {
          conversationId: created.view.conversationId,
          accessToken: created.accessToken,
        };
        setSession(nextSession);
        const detail = await fetchDemoJourney(nextSession.conversationId, nextSession.accessToken);
        setJourney(detail.journey);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load playground scenario.");
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void startScenario(scenario, language);
  }, []);

  useEffect(() => {
    if (!journey) return;
    let cancelled = false;
    void Promise.all([
      predictDemoRecovery({
        brand: "DEMO_APPAREL",
        ndrReason: journey.ndr.reasonCode,
        paymentMode: journey.shipment.paymentMode === "PREPAID" ? "PREPAID" : "COD",
        codAmount: journey.shipment.codAmount ? Number(journey.shipment.codAmount) : 0,
        attemptNo: journey.ndr.attemptNo,
        city: journey.shipment.city,
        pincode: journey.shipment.pincode,
        recoveryAction: journey.aiActivity.authoritativeAction ?? "SCHEDULE_REATTEMPT",
      }).catch(() => null),
      fetchDemoBanditState().catch(() => null),
    ]).then(([predRes, banditRes]) => {
      if (cancelled) return;
      if (predRes) setRecoveryPred(predRes.prediction);
      if (banditRes) setBanditState(banditRes.bandit);
    });
    return () => {
      cancelled = true;
    };
  }, [journey]);

  const handleBanditStep = async () => {
    if (banditBusy || !journey) return;
    setBanditBusy(true);
    setMlError(null);
    try {
      const res = await stepDemoBandit({
        scenario,
        paymentMode: journey.shipment.paymentMode === "PREPAID" ? "PREPAID" : "COD",
        attemptNo: journey.ndr.attemptNo,
        city: journey.shipment.city,
      });
      setLastBanditStep(res.step);
      setBanditState(res.step.state);
    } catch (err) {
      setMlError(err instanceof Error ? err.message : "Bandit step failed.");
    } finally {
      setBanditBusy(false);
    }
  };

  const handleBanditBatch = async () => {
    if (banditBusy) return;
    setBanditBusy(true);
    setMlError(null);
    try {
      const res = await batchDemoBandit(25, 42);
      setBanditState(res.batch.state);
    } catch (err) {
      setMlError(err instanceof Error ? err.message : "Bandit batch failed.");
    } finally {
      setBanditBusy(false);
    }
  };

  const handleSend = async (text: string) => {
    if (!session || !text.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      await sendCustomerChatMessage({
        conversationId: session.conversationId,
        accessToken: session.accessToken,
        message: text.trim(),
        clientMessageId: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      });
      const updated = await fetchDemoJourney(session.conversationId, session.accessToken);
      setJourney(updated.journey);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message.");
    } finally {
      setSending(false);
    }
  };

  const handleFailureMode = async (mode: DemoFailureMode) => {
    if (!session) return;
    setError(null);
    try {
      await setDemoFailureSimulation({
        conversationId: session.conversationId,
        accessToken: session.accessToken,
        mode,
      });
      const updated = await fetchDemoJourney(session.conversationId, session.accessToken);
      setJourney(updated.journey);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update simulation mode.");
    }
  };

  const handleReset = async () => {
    if (!session) return;
    setLoading(true);
    setError(null);
    try {
      await resetDemoConversation({
        conversationId: session.conversationId,
        accessToken: session.accessToken,
      });
      await startScenario(scenario, language);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset scenario.");
      setLoading(false);
    }
  };

  return (
    <div
      className={
        embedded
          ? "rounded-xl border border-slate-800 bg-[#060b16] p-5 text-slate-100"
          : "bg-[#060b16] py-8 text-slate-100"
      }
    >
      <div className={embedded ? "space-y-5" : "mx-auto max-w-7xl px-4 sm:px-6 space-y-6"}>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              Customer Experience Playground
            </p>
            <h1 className="mt-1 text-xl font-semibold text-white">
              Interactive Recovery &amp; Policy Sandbox
            </h1>
          </div>
          <Button variant="darkSecondary" size="sm" onClick={handleReset} disabled={loading}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset Synthetic Shipment
          </Button>
        </div>

        {error && (
          <ErrorState
            message={error}
            dark
            onRetry={() => void startScenario(scenario, language)}
          />
        )}

        {loading && !journey ? (
          <LoadingState label="Starting synthetic playground session..." dark />
        ) : journey ? (
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Left: Shipment Context & Simulation Controls */}
            <aside className="lg:col-span-3 space-y-4">
              <div className="rounded-xl border border-slate-800 bg-[#0a1122] p-4 text-xs space-y-3">
                <h2 className="text-sm font-semibold text-white">Shipment Context</h2>
                <div className="space-y-1.5 text-slate-300">
                  <p>
                    <span className="text-slate-400">AWB:</span>{" "}
                    <span className="font-mono font-semibold text-white">
                      {journey.shipment.awb}
                    </span>
                  </p>
                  <p>
                    <span className="text-slate-400">Brand:</span> {journey.shipment.brandName}
                  </p>
                  <p>
                    <span className="text-slate-400">Reason:</span>{" "}
                    {formatFriendlyLabel(journey.ndr.reasonCode)}
                  </p>
                  <p>
                    <span className="text-slate-400">Payment:</span> {journey.shipment.paymentMode}
                  </p>
                  <p>
                    <span className="text-slate-400">Status:</span>{" "}
                    <span className="text-cyan-300">
                      {formatFriendlyLabel(journey.shipment.status)}
                    </span>
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-amber-500/30 bg-[#0a1122] p-4 text-xs space-y-3">
                <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                  <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                  Simulation Controls
                </div>
                <div>
                  <label htmlFor="pg-scenario" className="block text-[11px] text-slate-400">
                    Scenario
                  </label>
                  <select
                    id="pg-scenario"
                    value={scenario}
                    onChange={(e) => {
                      const next = e.target.value as DemoScenarioId;
                      setScenario(next);
                      void startScenario(next, language);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  >
                    {SCENARIO_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pg-language" className="block text-[11px] text-slate-400">
                    Language
                  </label>
                  <select
                    id="pg-language"
                    value={language}
                    onChange={(e) => {
                      const next = e.target.value as LanguageCode;
                      setLanguage(next);
                      void startScenario(scenario, next);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="EN">English</option>
                    <option value="HI">Hindi</option>
                    <option value="HINGLISH">Hinglish</option>
                    <option value="TA">Tamil</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="pg-failure" className="block text-[11px] text-slate-400">
                    TMS Failure Simulation
                  </label>
                  <select
                    id="pg-failure"
                    value={journey.failureSimulation}
                    onChange={(e) => void handleFailureMode(e.target.value as DemoFailureMode)}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  >
                    {FAILURE_MODES.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </aside>

            {/* Centre: Customer Conversation */}
            <section className="lg:col-span-5 flex flex-col rounded-xl border border-slate-800 bg-[#0a1122] overflow-hidden">
              <div className="border-b border-slate-800 px-4 py-3">
                <h2 className="text-sm font-semibold text-white">Customer Conversation</h2>
                <p className="text-[11px] text-slate-400">
                  Test free-form replies, preference changes, address corrections, prepaid switch,
                  or STOP.
                </p>
              </div>
              <div className="flex-1 min-h-[340px] max-h-[460px] overflow-y-auto p-4 space-y-2.5 bg-slate-950/60">
                {journey.chatView.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`flex ${m.sender === "CUSTOMER" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-lg px-3 py-2 text-xs ${
                        m.sender === "CUSTOMER"
                          ? "bg-blue-600 text-white"
                          : "bg-slate-800 text-slate-100"
                      }`}
                    >
                      <p>{m.text}</p>
                    </div>
                  </div>
                ))}
              </div>
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void handleSend(draft);
                }}
                className="border-t border-slate-800 p-3 flex gap-2"
              >
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={sending || !journey.chatView.canReply}
                  placeholder="Type a customer message..."
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
                <Button
                  variant="darkPrimary"
                  type="submit"
                  disabled={sending || !journey.chatView.canReply || !draft.trim()}
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  Send
                </Button>
              </form>
            </section>

            {/* Right: Decision Details */}
            <aside className="lg:col-span-4 rounded-xl border border-slate-800 bg-[#0a1122] p-4 text-xs space-y-4">
              <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
                <ShieldCheck className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-white">Decision Details</h2>
              </div>

              <div className="space-y-2 text-slate-300">
                <p className="font-semibold text-cyan-300">AI Interpretation</p>
                <p>
                  <span className="text-slate-400">Provider mode:</span>{" "}
                  {journey.aiActivity.mode === "LIVE_GEMINI"
                    ? "Live Gemini"
                    : journey.aiActivity.mode === "FALLBACK"
                      ? "Deterministic fallback"
                      : "Deterministic demo"}
                </p>
                <p>
                  <span className="text-slate-400">Detected intent:</span>{" "}
                  {formatFriendlyLabel(journey.aiActivity.currentIntent)}
                </p>
                <p>
                  <span className="text-slate-400">Language:</span>{" "}
                  {journey.aiActivity.detectedLanguage}
                </p>
              </div>

              <div className="space-y-2 border-t border-slate-800 pt-3 text-slate-300">
                <p className="font-semibold text-emerald-400">Policy Validation &amp; Decision</p>
                <p>
                  <span className="text-slate-400">Workflow state:</span>{" "}
                  {formatFriendlyLabel(journey.workflow.workflowState)}
                </p>
                <p>
                  <span className="text-slate-400">Authoritative action:</span>{" "}
                  {formatFriendlyLabel(journey.aiActivity.authoritativeAction)}
                </p>
                <p>
                  <span className="text-slate-400">Operational promotion:</span>{" "}
                  {journey.aiActivity.readinessStatus === "READY"
                    ? "Ready"
                    : "Operational Promotion Pending"}
                </p>
              </div>

              <div className="space-y-2 border-t border-slate-800 pt-3 text-slate-300">
                <p className="font-semibold text-amber-300">Execution Result</p>
                <p>
                  <span className="text-slate-400">TMS adapter:</span> Simulated TMS operation
                </p>
                <p>
                  <span className="text-slate-400">Operation status:</span>{" "}
                  {journey.tmsExecution
                    ? formatFriendlyLabel(journey.tmsExecution.status)
                    : "Not dispatched"}
                </p>
                {journey.tmsExecution?.lastErrorMessage && (
                  <p className="text-red-300">{journey.tmsExecution.lastErrorMessage}</p>
                )}
              </div>

              {/* Simulation-Trained Recovery Prediction */}
              <div className="space-y-2 border-t border-slate-800 pt-3 text-slate-300">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-blue-300">Recovery Prediction</p>
                  <span className="rounded bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-medium text-blue-300">
                    {recoveryPred ? "Active — Simulation Trained" : "ML Offline"}
                  </span>
                </div>
                {recoveryPred ? (
                  <>
                    <p>
                      <span className="text-slate-400">Predicted:</span>{" "}
                      <strong className="text-white">{recoveryPred.predicted_outcome}</strong> (
                      {(recoveryPred.recovery_probability * 100).toFixed(1)}%)
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Model: <span className="font-mono text-slate-200">{recoveryPred.model_version}</span>
                    </p>
                    <p className="text-[10px] text-amber-300/90">
                      Probability is a model estimate, not a guaranteed delivery outcome. Live operational validation: Not established.
                    </p>
                  </>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    Start the Python ML service on port 8000 for live simulation-trained predictions.
                  </p>
                )}
              </div>

              {/* LinUCB Contextual Bandit Learning Loop */}
              <div className="space-y-2 border-t border-slate-800 pt-3 text-slate-300">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-violet-300">LinUCB Contextual Bandit</p>
                  <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                    {banditState ? "Active — Learning in Simulation" : "ML Offline"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="darkSecondary"
                    size="sm"
                    disabled={banditBusy}
                    onClick={() => void handleBanditStep()}
                  >
                    {banditBusy ? "Running..." : "Run Bandit Step"}
                  </Button>
                  <Button
                    variant="darkSecondary"
                    size="sm"
                    disabled={banditBusy}
                    onClick={() => void handleBanditBatch()}
                  >
                    Train 25 Episodes
                  </Button>
                </div>
                {mlError && <p className="text-[11px] text-red-300">{mlError}</p>}
                {lastBanditStep && (
                  <div className="rounded border border-slate-800 bg-slate-900/70 p-2.5 text-[11px] space-y-1">
                    <p>
                      <span className="text-slate-400">Selected:</span>{" "}
                      <strong className="text-white">{lastBanditStep.selected_action}</strong> (p=
                      {lastBanditStep.selection_probability ?? "—"})
                    </p>
                    <p>
                      <span className="text-slate-400">Outcome:</span> {lastBanditStep.simulated_outcome} ·{" "}
                      <span className="text-slate-400">Reward:</span>{" "}
                      <strong className="text-emerald-300">{lastBanditStep.reward}</strong> · Updated:{" "}
                      {lastBanditStep.parameter_updated ? "Yes" : "No"}
                    </p>
                    <p className="text-[10px] text-slate-400">
                      UCB Scores:{" "}
                      {Object.entries(lastBanditStep.action_scores)
                        .map(([a, s]) => `${a}=${Number(s).toFixed(3)}`)
                        .join(" · ")}
                    </p>
                  </div>
                )}
                {banditState && (
                  <p className="text-[11px] text-slate-400">
                    Persisted updates: <strong className="text-slate-200">{banditState.sample_count}</strong> ·
                    Cumulative reward:{" "}
                    <strong className="text-slate-200">{banditState.cumulative_reward}</strong> · Avg:{" "}
                    <strong className="text-slate-200">{banditState.average_reward}</strong>
                  </p>
                )}
                <p className="text-[10px] text-amber-300/90">
                  Deterministic baseline currently outperforms LinUCB in average reward; deterministic rules remain authoritative. Live operational validation: Not established.
                </p>
              </div>
            </aside>
          </div>
        ) : null}
      </div>
    </div>
  );
}
