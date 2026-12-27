import { useState, type FormEvent } from "react";
import { Check, Copy, Lock, Route } from "lucide-react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import { fetchOpsBrands, loginOpsOperator } from "../../services/opsApi";
import { Button } from "../../components/ui";

const IS_PRODUCTION = import.meta.env.PROD;
const DEV_ONLY_ACCESS_CODE = IS_PRODUCTION ? "" : "12341234";

export function OpsLoginView({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { setAuth, setBrands, sessionExpiredMessage, clearSessionExpiredMessage } = useOpsAuth();
  const [operatorId, setOperatorId] = useState("op_lead");
  const [displayName, setDisplayName] = useState("Operations Lead");
  const [accessCode, setAccessCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCopyCode = async () => {
    if (!DEV_ONLY_ACCESS_CODE) return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(DEV_ONLY_ACCESS_CODE);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setAccessCode(DEV_ONLY_ACCESS_CODE);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading) return;

    const trimmedCode = accessCode.trim();
    if (!trimmedCode) {
      setError(
        IS_PRODUCTION
          ? "Please enter your operator access code to sign in."
          : "Please enter the demo access code (12341234) to sign in."
      );
      return;
    }

    setLoading(true);
    setError(null);
    clearSessionExpiredMessage();
    try {
      const res = await loginOpsOperator({
        operatorId: operatorId.trim(),
        displayName: displayName.trim() || undefined,
        accessCode: trimmedCode,
      });
      setAuth({ token: res.token, operator: res.operator });
      const brandRes = await fetchOpsBrands(res.token).catch(() => ({ brands: [] }));
      setBrands(brandRes.brands);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Operator sign-in failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-12 text-slate-900 flex flex-col items-center justify-center">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Route className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-base font-semibold text-slate-900">ReRoutePilot Operations</h1>
            <p className="text-xs text-slate-500">Delivery Recovery &amp; Exception Console</p>
          </div>
        </div>

        {/* Demo Access Code Banner (development only) */}
        {!IS_PRODUCTION && (
          <div className="mt-5 rounded-lg border border-blue-200 bg-blue-50/80 p-3.5 text-xs text-slate-800">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-semibold text-slate-900">Demo access code</p>
                <p className="mt-0.5 text-slate-700">
                  Use this code:{" "}
                  <strong className="font-mono text-sm tracking-wider text-blue-700">
                    {DEV_ONLY_ACCESS_CODE}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyCode()}
                aria-label="Copy demo access code"
                className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[11px] text-amber-900">
          <div className="flex items-start gap-2">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
            <p>
              {IS_PRODUCTION
                ? "Protected operations workspace. Sign in with your configured operator access code."
                : "Local development/demo access only. Production deployments fail closed and require an enterprise SSO/RBAC identity provider."}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
          <div>
            <label htmlFor="ops-operator-id" className="block text-xs font-medium text-slate-700">
              Operator ID
            </label>
            <input
              id="ops-operator-id"
              type="text"
              required
              value={operatorId}
              onChange={(e) => setOperatorId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="ops-display-name" className="block text-xs font-medium text-slate-700">
              Display Name
            </label>
            <input
              id="ops-display-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="ops-access-code" className="block text-xs font-medium text-slate-700">
              Access Code
            </label>
            <input
              id="ops-access-code"
              type="password"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value)}
              placeholder={IS_PRODUCTION ? "Enter operator access code" : "Enter 12341234"}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          {(error || sessionExpiredMessage) && (
            <p
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
            >
              {error ?? sessionExpiredMessage}
            </p>
          )}

          <Button type="submit" disabled={loading} className="w-full" size="lg">
            {loading ? "Signing in..." : "Sign in to Operations"}
          </Button>
        </form>

        <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4 text-xs text-slate-500">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onNavigate("/");
            }}
            className="font-medium text-slate-600 hover:text-slate-900"
          >
            ← Back to Public Overview
          </a>
          <a
            href="/demo"
            onClick={(e) => {
              e.preventDefault();
              onNavigate("/demo");
            }}
            className="font-medium text-blue-600 hover:text-blue-700"
          >
            Guided Demo →
          </a>
        </div>
      </div>
    </div>
  );
}
