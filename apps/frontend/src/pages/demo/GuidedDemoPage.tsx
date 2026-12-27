import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  CheckCircle2,
  ExternalLink,
  RotateCcw,
  ShieldCheck,
  Truck,
} from "lucide-react";
import { CustomerChatExperience } from "../../components/chat/CustomerChatExperience";
import {
  createDemoChatSession,
  fetchDemoJourney,
  predictDemoRecovery,
  requestCustomerHumanTakeover,
  resetDemoConversation,
  sendCustomerChatMessage,
} from "../../services/chatApi";
import type { SimRecoveryPrediction } from "../../types/ops";
import type {
  DemoJourneyView,
  DemoScenarioId,
  LanguageCode,
} from "../../types/chat";
import { Button, ErrorState, LoadingState, Timeline, formatFriendlyLabel } from "../../components/ui";

const STAGES = [
  { id: 1, title: "NDR detected" },
  { id: 2, title: "Recovery activated" },
  { id: 3, title: "Customer experience" },
  { id: 4, title: "AI intelligence" },
  { id: 5, title: "Recovery execution" },
  { id: 6, title: "Shipment monitoring" },
  { id: 7, title: "Business outcome" },
] as const;

const SCENARIOS: Array<{ id: DemoScenarioId; label: string }> = [
  { id: "CUSTOMER_NOT_REACHABLE", label: "Customer unreachable" },
  { id: "ADDRESS_ISSUE", label: "Address issue" },
  { id: "COD_NOT_READY", label: "COD not ready" },
  { id: "FUTURE_DELIVERY_REQUESTED", label: "Future delivery request" },
  { id: "CUSTOMER_REFUSED", label: "Customer refusal" },
];

const QUICK_PROMPTS = [
  "Can you deliver tomorrow evening?",
  "I am not available today.",
  "Please change my delivery address.",
  "STOP",
];

function readSessionFromHash(): { conversationId: string; accessToken: string } | null {
  if (typeof window === "undefined") return null;
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return null;
  const qs = new URLSearchParams(raw);
  const c = qs.get("c");
  const t = qs.get("t");
  return c && t ? { conversationId: c, accessToken: t } : null;
}

export function GuidedDemoPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [scenario, setScenario] = useState<DemoScenarioId>("CUSTOMER_NOT_REACHABLE");
  const [language, setLanguage] = useState<LanguageCode>("EN");
  const [stage, setStage] = useState<number>(1);
  const [session, setSession] = useState<{ conversationId: string; accessToken: string } | null>(() =>
    readSessionFromHash()
  );
  const [journey, setJourney] = useState<DemoJourneyView | null>(null);
  const [recoveryPred, setRecoveryPred] = useState<SimRecoveryPrediction | null>(null);
  const [recoveryUnavailable, setRecoveryUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initSeqRef = useRef(0);

  const startNewDemo = useCallback(
    async (nextScenario: DemoScenarioId, nextLanguage: LanguageCode) => {
      const seq = ++initSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const created = await createDemoChatSession({
          scenario: nextScenario,
          language: nextLanguage,
        });
        if (seq !== initSeqRef.current) return;
        const nextSession = {
          conversationId: created.view.conversationId,
          accessToken: created.accessToken,
        };
        setSession(nextSession);
        if (typeof window !== "undefined") {
          window.history.replaceState(
            null,
            "",
            `/demo#c=${encodeURIComponent(nextSession.conversationId)}&t=${encodeURIComponent(
              nextSession.accessToken
            )}`
          );
        }
        const detail = await fetchDemoJourney(nextSession.conversationId, nextSession.accessToken);
        if (seq !== initSeqRef.current) return;
        setJourney(detail.journey);
      } catch (err) {
        if (seq !== initSeqRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to initialize demo session.");
      } finally {
        if (seq === initSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const seq = ++initSeqRef.current;
    async function init() {
      const existing = readSessionFromHash();
      if (existing) {
        try {
          const detail = await fetchDemoJourney(existing.conversationId, existing.accessToken);
          if (seq !== initSeqRef.current) return;
          setSession(existing);
          setJourney(detail.journey);
          setLoading(false);
          return;
        } catch {
          if (seq !== initSeqRef.current) return;
          // Fall through to create a fresh demo session
        }
      }
      if (seq === initSeqRef.current) {
        await startNewDemo(scenario, language);
      }
    }
    void init();
    return () => {
      // Invalidate any in-flight init from an unmounted StrictMode pass
      initSeqRef.current += 1;
    };
  }, [startNewDemo]);

  useEffect(() => {
    if (!journey) return;
    let cancelled = false;
    void predictDemoRecovery({
      brand: journey.shipment.brandName === "Demo Apparel" ? "DEMO_APPAREL" : journey.shipment.brandName,
      ndrReason: journey.ndr.reasonCode,
      paymentMode: journey.shipment.paymentMode === "PREPAID" ? "PREPAID" : "COD",
      codAmount: journey.shipment.codAmount ? Number(journey.shipment.codAmount) : 0,
      attemptNo: journey.ndr.attemptNo,
      city: journey.shipment.city,
      pincode: journey.shipment.pincode,
      recoveryAction: journey.aiActivity.authoritativeAction ?? "SCHEDULE_REATTEMPT",
    })
      .then((res) => {
        if (!cancelled) {
          setRecoveryPred(res.prediction);
          setRecoveryUnavailable(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRecoveryPred(null);
          setRecoveryUnavailable(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [journey]);

  const handleSendMessage = async (text: string) => {
    if (!session || !text.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      await sendCustomerChatMessage({
        conversationId: session.conversationId,
        accessToken: session.accessToken,
        message: text.trim(),
        clientMessageId: `demo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      });
      const updated = await fetchDemoJourney(session.conversationId, session.accessToken);
      setJourney(updated.journey);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Message failed.");
    } finally {
      setSending(false);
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
      await startNewDemo(scenario, language);
      setStage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset demo.");
      setLoading(false);
    }
  };

  const lastCustomerMsg =
    [...(journey?.chatView.messages ?? [])]
      .reverse()
      .find((m) => m.sender === "CUSTOMER")?.text ?? "No customer reply submitted yet.";

  const providerLabel =
    journey?.aiActivity.mode === "LIVE_GEMINI"
      ? `Live Gemini (${journey.aiActivity.provider})`
      : journey?.aiActivity.mode === "FALLBACK"
        ? "Deterministic fallback"
        : "Deterministic demo engine";

  return (
    <div className="bg-[#060b16] py-8 text-slate-100">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 space-y-6">
        {/* Top Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              Guided Product Demonstration
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-white">
              End-to-End Delivery Recovery Journey
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <select
              aria-label="Demo scenario"
              value={scenario}
              onChange={(e) => {
                const next = e.target.value as DemoScenarioId;
                setScenario(next);
                void startNewDemo(next, language);
              }}
              className="rounded-lg border border-slate-700 bg-[#0a1122] px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              {SCENARIOS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Demo language"
              value={language}
              onChange={(e) => {
                const next = e.target.value as LanguageCode;
                setLanguage(next);
                setStage(1);
                void startNewDemo(scenario, next);
              }}
              className="rounded-lg border border-slate-700 bg-[#0a1122] px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              <option value="EN">English</option>
              <option value="HI">Hindi</option>
              <option value="HINGLISH">Hinglish</option>
              <option value="TA">Tamil</option>
            </select>

            <Button variant="darkSecondary" size="sm" onClick={handleReset} disabled={loading}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset
            </Button>
          </div>
        </div>

        {/* 7-Stage Stepper */}
        <nav aria-label="Demo stages" className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {STAGES.map((s) => {
            const active = stage === s.id;
            const visited = stage > s.id;
            return (
              <button
                key={s.id}
                type="button"
                disabled={loading}
                onClick={() => setStage(s.id)}
                aria-current={active ? "step" : undefined}
                className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  active
                    ? "border-blue-500 bg-blue-950/60 text-white"
                    : visited
                      ? "border-slate-700 bg-[#0a1122] text-slate-200 hover:border-slate-600"
                      : "border-slate-800 bg-[#0a1122]/60 text-slate-400 hover:border-slate-700"
                }`}
              >
                <span className="block text-[10px] font-semibold text-cyan-400">
                  Stage 0{s.id}
                </span>
                <span className="mt-0.5 block truncate text-xs font-medium">{s.title}</span>
              </button>
            );
          })}
        </nav>

        {error && <ErrorState message={error} dark />}

        {loading && !journey ? (
          <LoadingState label="Initializing synthetic shipment journey..." dark />
        ) : journey ? (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Main Stage Workspace */}
            <div className="lg:col-span-8 rounded-xl border border-slate-800 bg-[#0a1122] p-6">
              {stage === 1 && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold text-white">
                      Stage 1 — NDR Detected
                    </h2>
                    <span className="rounded-md border border-amber-500/30 bg-amber-950/50 px-2.5 py-1 text-[11px] font-medium text-amber-300">
                      Synthetic Demo Event
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">
                    A failed delivery event enters ReRoutePilot with shipment context, attempt
                    count, and failure reason.
                  </p>
                  <dl className="grid gap-4 rounded-lg border border-slate-800 bg-slate-900/60 p-4 text-xs sm:grid-cols-3">
                    <div>
                      <dt className="text-slate-400">AWB</dt>
                      <dd className="mt-1 font-mono font-semibold text-white">
                        {journey.shipment.awb}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Brand</dt>
                      <dd className="mt-1 font-medium text-white">
                        {journey.shipment.brandName}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">NDR Reason</dt>
                      <dd className="mt-1 font-medium text-amber-300">
                        {formatFriendlyLabel(journey.ndr.reasonCode)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Attempt Number</dt>
                      <dd className="mt-1 font-medium text-white">Attempt #{journey.ndr.attemptNo}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Payment Mode</dt>
                      <dd className="mt-1 font-medium text-white">
                        {journey.shipment.paymentMode}
                        {journey.shipment.codAmount ? ` (₹${journey.shipment.codAmount})` : ""}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Destination &amp; Time</dt>
                      <dd className="mt-1 text-slate-200">
                        {journey.shipment.city} ({journey.shipment.pincode}) ·{" "}
                        {new Date(journey.ndr.attemptedAt).toLocaleString()}
                      </dd>
                    </div>
                  </dl>
                </div>
              )}

              {stage === 2 && (
                <div className="space-y-5">
                  <h2 className="text-lg font-semibold text-white">
                    Stage 2 — Recovery Activated
                  </h2>
                  <p className="text-xs text-slate-300">
                    Before reaching out to the customer, the backend validates shipment eligibility,
                    opt-out status, and brand-permitted recovery actions.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2 text-xs">
                    <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
                      <p className="font-semibold text-cyan-300">Backend Eligibility Checks</p>
                      <ul className="mt-2.5 space-y-2 text-slate-300">
                        <li className="flex items-center gap-2">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          Customer opt-out status: {journey.workflow.optedOut ? "Opted out" : "Eligible"}
                        </li>
                        <li className="flex items-center gap-2">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          Workflow state: {formatFriendlyLabel(journey.workflow.workflowState)}
                        </li>
                        <li className="flex items-center gap-2">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          Human takeover: {journey.workflow.humanTakeoverActive ? "Active" : "Inactive"}
                        </li>
                      </ul>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
                      <p className="font-semibold text-cyan-300">Permitted Recovery Rules</p>
                      <ul className="mt-2.5 space-y-2 text-slate-300">
                        <li>• Reattempt requires valid future non-Sunday date &amp; slot</li>
                        <li>• Address updates require house/street and 6-digit pincode</li>
                        <li>• Explicit customer confirmation required before TMS write-back</li>
                        <li>• STOP keyword immediately halts automated messaging</li>
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              {stage === 3 && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-lg font-semibold text-white">
                        Stage 3 — Customer Experience
                      </h2>
                      <p className="text-xs text-slate-300">
                        Interact with the unified ReRoutePilot customer chat (English, Hindi, Hinglish, or Tamil).
                      </p>
                    </div>
                    {session && (
                      <a
                        href={`/chat#c=${encodeURIComponent(
                          session.conversationId
                        )}&t=${encodeURIComponent(session.accessToken)}`}
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate(
                            `/chat#c=${encodeURIComponent(
                              session.conversationId
                            )}&t=${encodeURIComponent(session.accessToken)}`
                          );
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-slate-800"
                      >
                        Continue in Full Chat View
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  {/* Quick Prompts */}
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={sending || !journey.chatView.canReply}
                        onClick={() => void handleSendMessage(prompt)}
                        className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-blue-500 hover:text-white disabled:opacity-40"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>

                  <CustomerChatExperience
                    view={journey.chatView}
                    loading={loading}
                    sending={sending}
                    error={null}
                    compact
                    onSendMessage={handleSendMessage}
                    onRequestHumanTakeover={async () => {
                      if (!session) return;
                      setSending(true);
                      try {
                        await requestCustomerHumanTakeover({
                          conversationId: session.conversationId,
                          accessToken: session.accessToken,
                          reason: "Customer requested human support",
                        });
                        const updated = await fetchDemoJourney(
                          session.conversationId,
                          session.accessToken
                        );
                        setJourney(updated.journey);
                      } finally {
                        setSending(false);
                      }
                    }}
                  />
                </div>
              )}

              {stage === 4 && (
                <div className="space-y-4">
                  <h2 className="text-lg font-semibold text-white">
                    Stage 4 — AI Intelligence &amp; Policy Separation
                  </h2>
                  <p className="text-xs text-slate-300">
                    ReRoutePilot separates language understanding from backend authorization. AI
                    never executes shipment actions directly.
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2 text-xs">
                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                      <div className="flex items-center gap-2 font-semibold text-cyan-300">
                        <Bot className="h-4 w-4" aria-hidden="true" />
                        What the customer requested (AI)
                      </div>
                      <p className="text-slate-400">
                        Latest message:{" "}
                        <span className="text-slate-100">&ldquo;{lastCustomerMsg}&rdquo;</span>
                      </p>
                      <p className="text-slate-400">
                        Provider mode: <span className="text-slate-100">{providerLabel}</span>
                      </p>
                      <p className="text-slate-400">
                        Language:{" "}
                        <span className="text-slate-100">{journey.aiActivity.detectedLanguage}</span>
                      </p>
                      <p className="text-slate-400">
                        Detected intent:{" "}
                        <span className="text-slate-100">
                          {formatFriendlyLabel(journey.aiActivity.currentIntent)}
                        </span>
                      </p>
                      <p className="text-slate-400">
                        Extracted date/slot:{" "}
                        <span className="text-slate-100">
                          {journey.workflow.requestedDateIso ?? "None"}{" "}
                          {journey.workflow.requestedSlot
                            ? `(${formatFriendlyLabel(journey.workflow.requestedSlot)})`
                            : ""}
                        </span>
                      </p>
                    </div>

                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-blue-300">
                          Recovery Prediction (ML)
                        </span>
                        <span className="rounded bg-blue-500/20 px-2 py-0.5 text-[10px] font-medium text-blue-300">
                          {recoveryPred ? "Active — Simulation Trained" : "ML Service Offline"}
                        </span>
                      </div>
                      {recoveryPred ? (
                        <>
                          <p className="text-slate-400">
                            Predicted outcome:{" "}
                            <span className="font-semibold text-white">
                              {recoveryPred.predicted_outcome}
                            </span>{" "}
                            · Recovery probability:{" "}
                            <span className="font-semibold text-emerald-300">
                              {(recoveryPred.recovery_probability * 100).toFixed(1)}%
                            </span>
                          </p>
                          <p className="text-[11px] text-slate-400">
                            Model: <span className="font-mono text-slate-200">{recoveryPred.model_version}</span>{" "}
                            ({recoveryPred.model_metadata.selected_model ?? "classifier"})
                          </p>
                          <ul className="space-y-1 text-[11px] text-slate-300">
                            {recoveryPred.feature_explanations.slice(0, 3).map((exp) => (
                              <li key={exp.feature}>
                                • <span className="text-slate-100">{exp.feature}={String(exp.value)}</span>:{" "}
                                {exp.reason}
                              </li>
                            ))}
                          </ul>
                          <p className="text-[10px] text-amber-300/90">
                            Probability is a model estimate, not a guaranteed delivery outcome. Live operational validation: Not established.
                          </p>
                        </>
                      ) : (
                        <p className="text-[11px] text-slate-400">
                          {recoveryUnavailable
                            ? "Start the Python ML service on port 8000 to run live simulation-trained recovery inference."
                            : "Evaluating recovery probability..."}
                        </p>
                      )}
                    </div>

                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                      <div className="flex items-center gap-2 font-semibold text-emerald-400">
                        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                        Deterministic Backend Validation
                      </div>
                      <p className="text-slate-400">
                        Authoritative action:{" "}
                        <span className="text-slate-100">
                          {formatFriendlyLabel(journey.aiActivity.authoritativeAction)}
                        </span>
                      </p>
                      <p className="text-slate-400">
                        Customer confirmed:{" "}
                        <span className="text-slate-100">
                          {journey.workflow.isConfirmedByCustomer ? "Yes" : "Awaiting confirmation"}
                        </span>
                      </p>
                      <p className="text-slate-400">
                        Policy status:{" "}
                        <span className="text-slate-100">
                          {journey.workflow.optedOut
                            ? "Blocked — Opted out"
                            : journey.workflow.humanTakeoverActive
                              ? "Paused — Human takeover"
                              : "Policy checks enforced"}
                        </span>
                      </p>
                      <p className="text-slate-400">
                        Readiness:{" "}
                        <span className="text-slate-100">
                          {formatFriendlyLabel(journey.aiActivity.readinessStatus)}
                        </span>
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {stage === 5 && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold text-white">
                      Stage 5 — Recovery Execution
                    </h2>
                    <span className="rounded-md border border-amber-500/30 bg-amber-950/50 px-2.5 py-1 text-[11px] font-medium text-amber-300">
                      Simulated TMS operation
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">
                    The guided demo runs against an isolated dry-run TMS adapter. No real carrier
                    shipment is modified.
                  </p>
                  {journey.tmsExecution ? (
                    <dl className="grid gap-3 rounded-lg border border-slate-800 bg-slate-900/70 p-4 text-xs sm:grid-cols-2">
                      <div>
                        <dt className="text-slate-400">Approved Action</dt>
                        <dd className="mt-1 font-semibold text-white">
                          {formatFriendlyLabel(journey.tmsExecution.operationType)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Execution Result</dt>
                        <dd className="mt-1 font-semibold text-cyan-300">
                          {formatFriendlyLabel(journey.tmsExecution.status)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Idempotency Key</dt>
                        <dd className="mt-1 font-mono text-slate-300">
                          {journey.tmsExecution.idempotencyKey}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Error / Notes</dt>
                        <dd className="mt-1 text-slate-300">
                          {journey.tmsExecution.lastErrorMessage ?? "No errors recorded."}
                        </dd>
                      </div>
                    </dl>
                  ) : (
                    <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4 text-xs text-slate-300">
                      No TMS operation has been dispatched yet. Complete customer confirmation in
                      Stage 3 to trigger a simulated write-back.
                    </div>
                  )}
                </div>
              )}

              {stage === 6 && (
                <div className="space-y-4">
                  <h2 className="text-lg font-semibold text-white">
                    Stage 6 — Shipment Monitoring
                  </h2>
                  <p className="text-xs text-slate-300">
                    Every NDR detection, customer message, policy decision, and TMS operation is
                    recorded in a persistent shipment timeline.
                  </p>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4">
                    <Timeline entries={journey.timeline} dark />
                  </div>
                </div>
              )}

              {stage === 7 && (
                <div className="space-y-4">
                  <h2 className="text-lg font-semibold text-white">
                    Stage 7 — Business Outcome
                  </h2>
                  <p className="text-xs text-slate-300">
                    ReRoutePilot only marks a shipment as physically delivered when authoritative
                    carrier delivery confirmation is recorded.
                  </p>
                  <dl className="grid gap-3 rounded-lg border border-slate-800 bg-slate-900/70 p-4 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-slate-400">Recovery Action</dt>
                      <dd className="mt-1 font-semibold text-white">
                        {formatFriendlyLabel(journey.aiActivity.executedAction)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Execution Result</dt>
                      <dd className="mt-1 font-semibold text-white">
                        {formatFriendlyLabel(journey.tmsExecution?.status ?? "PENDING")}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Delivery outcome verification</dt>
                      <dd className="mt-1 font-semibold text-amber-300">
                        {journey.shipment.status === "DELIVERED"
                          ? "Verified Delivered"
                          : "Pending carrier delivery evidence"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Human Intervention</dt>
                      <dd className="mt-1 font-semibold text-white">
                        {journey.workflow.humanTakeoverActive ? "Escalated to operator" : "None"}
                      </dd>
                    </div>
                  </dl>
                  <div className="flex flex-wrap gap-3 pt-2">
                    <Button
                      variant="darkPrimary"
                      size="sm"
                      onClick={() =>
                        onNavigate(`/ops/shipments/${encodeURIComponent(journey.shipment.awb)}`)
                      }
                    >
                      <Truck className="h-3.5 w-3.5" aria-hidden="true" />
                      Inspect in Operations Console
                    </Button>
                    <Button
                      variant="darkSecondary"
                      size="sm"
                      onClick={() => onNavigate("/playground")}
                    >
                      Try Customer Playground
                    </Button>
                  </div>
                </div>
              )}

              {/* Prev / Next Controls */}
              <div className="mt-6 flex items-center justify-between border-t border-slate-800 pt-4">
                <Button
                  variant="darkSecondary"
                  size="sm"
                  disabled={stage <= 1}
                  onClick={() => setStage((s) => Math.max(1, s - 1))}
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Previous Stage
                </Button>
                <span className="text-xs text-slate-400">
                  Stage {stage} of {STAGES.length}
                </span>
                <Button
                  variant="darkPrimary"
                  size="sm"
                  disabled={stage >= STAGES.length}
                  onClick={() => setStage((s) => Math.min(STAGES.length, s + 1))}
                >
                  Next Stage
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>

            {/* Contextual Side Panel */}
            <aside className="lg:col-span-4 space-y-4">
              <div className="rounded-xl border border-slate-800 bg-[#0a1122] p-5 text-xs space-y-3">
                <h3 className="text-sm font-semibold text-white">Shipment Snapshot</h3>
                <div className="space-y-2 text-slate-300">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">AWB</span>
                    <span className="font-mono font-semibold text-white">
                      {journey.shipment.awb}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Shipment Status</span>
                    <span className="text-cyan-300">
                      {formatFriendlyLabel(journey.shipment.status)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Workflow State</span>
                    <span>{formatFriendlyLabel(journey.workflow.workflowState)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">TMS Mode</span>
                    <span className="text-amber-300">Simulated TMS operation</span>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#0a1122] p-5 text-xs space-y-2">
                <h3 className="text-sm font-semibold text-white">Quick Links</h3>
                <p className="text-slate-400">
                  Inspect this shipment in the Operations Console or test edge cases in the
                  Customer Playground.
                </p>
                <div className="pt-2 flex flex-col gap-2">
                  <Button
                    variant="darkSecondary"
                    size="sm"
                    onClick={() =>
                      onNavigate(`/ops/shipments/${encodeURIComponent(journey.shipment.awb)}`)
                    }
                  >
                    Open Operations Shipment Detail
                  </Button>
                  <Button
                    variant="darkSecondary"
                    size="sm"
                    onClick={() => onNavigate("/playground")}
                  >
                    Open Customer Playground
                  </Button>
                </div>
              </div>
            </aside>
          </div>
        ) : null}
      </div>
    </div>
  );
}
