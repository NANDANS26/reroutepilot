import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  StatusBadge,
  formatFriendlyLabel,
} from "../../components/ui";
import {
  fetchOpsBrandConfigDetail,
  fetchOpsBrandConfigs,
  fetchOpsIntelligenceDiagnostics,
  updateOpsBrandConfig,
} from "../../services/opsApi";
import type { OpsBrandConfigDetail, OpsBrandConfigItem } from "../../types/ops";

const ALL_LANGUAGES: Array<"EN" | "HI" | "HINGLISH" | "TA"> = ["EN", "HI", "HINGLISH", "TA"];
const ALL_ACTIONS: Array<
  "SCHEDULE_REATTEMPT" | "UPDATE_ADDRESS" | "SWITCH_PAYMENT_MODE" | "CONFIRM_RTO" | "OPT_OUT"
> = ["SCHEDULE_REATTEMPT", "UPDATE_ADDRESS", "SWITCH_PAYMENT_MODE", "CONFIRM_RTO", "OPT_OUT"];

export function OpsSettingsPage() {
  const { auth, selectedBrandId } = useOpsAuth();
  const [configs, setConfigs] = useState<OpsBrandConfigItem[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<OpsBrandConfigDetail | null>(null);
  const [tone, setTone] = useState("POLITE_CONCISE");
  const [languages, setLanguages] = useState<Array<"EN" | "HI" | "HINGLISH" | "TA">>([]);
  const [actions, setActions] = useState<
    Array<"SCHEDULE_REATTEMPT" | "UPDATE_ADDRESS" | "SWITCH_PAYMENT_MODE" | "CONFIRM_RTO" | "OPT_OUT">
  >([]);
  const [maxReminders, setMaxReminders] = useState(2);
  const [mlReachable, setMlReachable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const loadBrandDetail = useCallback(
    async (brandId: string) => {
      if (!auth) return;
      const res = await fetchOpsBrandConfigDetail(auth.token, brandId);
      setSelectedDetail(res.detail);
      setTone(res.detail.activeConfig.communicationTone);
      setLanguages(res.detail.activeConfig.supportedLanguages);
      setActions(res.detail.activeConfig.allowedActions);
      setMaxReminders(res.detail.activeConfig.maxReminders);
    },
    [auth]
  );

  const load = useCallback(async () => {
    if (!auth) return;
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, diagRes] = await Promise.all([
        fetchOpsBrandConfigs(auth.token, selectedBrandId || undefined),
        fetchOpsIntelligenceDiagnostics(auth.token).catch(() => null),
      ]);
      setConfigs(cfgRes.configs);
      setMlReachable(diagRes ? diagRes.mlServiceReachable : null);
      if (cfgRes.configs[0]) {
        await loadBrandDetail(cfgRes.configs[0].brandId);
      } else {
        setSelectedDetail(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settings.");
    } finally {
      setLoading(false);
    }
  }, [auth, selectedBrandId, loadBrandDetail]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!auth || !selectedDetail) return;
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      const res = await updateOpsBrandConfig(auth.token, selectedDetail.brand.id, {
        expectedVersion: selectedDetail.activeConfig.version,
        communicationTone: tone,
        supportedLanguages: languages,
        allowedActions: actions,
        maxReminders,
      });
      setSelectedDetail(res.detail);
      setSavedMessage(`Saved configuration version v${res.detail.activeConfig.version}.`);
      const refreshed = await fetchOpsBrandConfigs(auth.token, selectedBrandId || undefined);
      setConfigs(refreshed.configs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update brand configuration.");
    } finally {
      setSaving(false);
    }
  };

  if (loading && configs.length === 0) {
    return <LoadingState label="Loading configuration and integration status..." />;
  }

  return (
    <div className="space-y-6">
      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {savedMessage && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {savedMessage}
        </div>
      )}

      {/* Integration & Operator Status */}
      <div className="grid gap-4 md:grid-cols-3">
        <section className="rounded-lg border border-slate-200 bg-white p-4 text-xs space-y-2">
          <h2 className="text-sm font-semibold text-slate-900">Operator Session</h2>
          <p className="text-slate-600">
            Operator: <strong className="text-slate-900">{auth?.operator.displayName}</strong> (
            {auth?.operator.operatorId})
          </p>
          <p className="text-slate-600">
            Session Type:{" "}
            {auth?.operator.isDevSession ? "Local Development Session" : "Authenticated Session"}
          </p>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-4 text-xs space-y-2">
          <h2 className="text-sm font-semibold text-slate-900">AI &amp; ML Services</h2>
          <div className="flex items-center justify-between">
            <span className="text-slate-600">ML Inference Service</span>
            <StatusBadge status={mlReachable ? "READY" : "NOT_READY"} />
          </div>
          <p className="text-slate-500">
            API keys and provider secrets are managed server-side and never exposed to the browser.
          </p>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-4 text-xs space-y-2">
          <h2 className="text-sm font-semibold text-slate-900">TMS &amp; Channel Status</h2>
          <p className="text-slate-600">
            Customer Channel: <strong className="text-slate-900">Web Chat Interface</strong> (No
            live WhatsApp Business API webhook)
          </p>
          <p className="text-slate-600">
            TMS Mode: <strong className="text-slate-900">Idempotent Sandbox / Dry-Run</strong>
          </p>
        </section>
      </div>

      {/* Brand Configuration */}
      {configs.length === 0 ? (
        <EmptyState title="No authorized brand configurations available" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="lg:col-span-4 rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-semibold text-slate-900">Brands</h2>
            </div>
            <ul className="divide-y divide-slate-100 text-xs">
              {configs.map((cfg) => (
                <li key={cfg.brandId}>
                  <button
                    type="button"
                    onClick={() => void loadBrandDetail(cfg.brandId)}
                    className={`flex w-full items-center justify-between px-4 py-3 text-left ${
                      selectedDetail?.brand.id === cfg.brandId
                        ? "bg-blue-50"
                        : "hover:bg-slate-50"
                    }`}
                  >
                    <div>
                      <p className="font-semibold text-slate-900">{cfg.brandName}</p>
                      <p className="text-[11px] text-slate-500">
                        {cfg.brandCode} · v{cfg.version}
                      </p>
                    </div>
                    <StatusBadge status={cfg.isActive ? "ACTIVE" : "CLOSED"} />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="lg:col-span-8 rounded-lg border border-slate-200 bg-white p-5 space-y-5">
            {selectedDetail ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      {selectedDetail.brand.name} — Configuration
                    </h2>
                    <p className="text-xs text-slate-500">
                      Active version v{selectedDetail.activeConfig.version}
                    </p>
                  </div>
                </div>

                <form onSubmit={handleSave} className="space-y-4 text-xs">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="cfg-tone" className="block font-medium text-slate-700">
                        Communication Tone
                      </label>
                      <select
                        id="cfg-tone"
                        value={tone}
                        onChange={(e) => setTone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                      >
                        <option value="POLITE_CONCISE">Polite &amp; Concise</option>
                        <option value="WARM_FRIENDLY">Warm &amp; Friendly</option>
                        <option value="FORMAL_ENTERPRISE">Formal Enterprise</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="cfg-reminders" className="block font-medium text-slate-700">
                        Max Reminders
                      </label>
                      <input
                        id="cfg-reminders"
                        type="number"
                        min={0}
                        max={1}
                        value={maxReminders}
                        onChange={(e) => setMaxReminders(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <p className="font-medium text-slate-700">Supported Languages</p>
                    <div className="mt-2 flex flex-wrap gap-3">
                      {ALL_LANGUAGES.map((lang) => (
                        <label key={lang} className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={languages.includes(lang)}
                            onChange={(e) => {
                              setLanguages((prev) =>
                                e.target.checked
                                  ? [...prev, lang]
                                  : prev.filter((item) => item !== lang)
                              );
                            }}
                          />
                          <span>{lang}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="font-medium text-slate-700">Permitted Recovery Actions</p>
                    <div className="mt-2 flex flex-wrap gap-3">
                      {ALL_ACTIONS.map((action) => (
                        <label key={action} className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={actions.includes(action)}
                            onChange={(e) => {
                              setActions((prev) =>
                                e.target.checked
                                  ? [...prev, action]
                                  : prev.filter((item) => item !== action)
                              );
                            }}
                          />
                          <span>{formatFriendlyLabel(action)}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <Button type="submit" disabled={saving || languages.length === 0}>
                    {saving ? "Saving..." : "Save Configuration Version"}
                  </Button>
                </form>

                {selectedDetail.audits.length > 0 && (
                  <div className="border-t border-slate-200 pt-4">
                    <h3 className="text-xs font-semibold text-slate-900">Audit History</h3>
                    <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
                      {selectedDetail.audits.slice(0, 5).map((audit) => (
                        <li key={audit.id} className="flex justify-between gap-2">
                          <span>
                            v{audit.version} updated by <strong>{audit.operatorId}</strong>
                          </span>
                          <time className="text-slate-400">
                            {new Date(audit.createdAt).toLocaleString()}
                          </time>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <EmptyState
                title="Select a brand to inspect configuration"
                description="Choose a brand from the list on the left to view or update its policies."
              />
            )}
          </section>
        </div>
      )}
    </div>
  );
}
