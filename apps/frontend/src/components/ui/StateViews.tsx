import type { ReactNode } from "react";
import { AlertCircle, Inbox, Loader2 } from "lucide-react";
import { Button } from "./Button";

export function LoadingState({
  label = "Loading data...",
  dark = false,
}: {
  label?: string;
  dark?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 rounded-lg border px-6 py-10 text-center ${
        dark
          ? "border-slate-800 bg-slate-900/50 text-slate-300"
          : "border-slate-200 bg-white text-slate-600"
      }`}
      role="status"
      aria-live="polite"
    >
      <Loader2 className="rp-spin h-5 w-5 text-blue-500" aria-hidden="true" />
      <p className="text-xs font-medium">{label}</p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  dark = false,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  dark?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 rounded-lg border px-6 py-10 text-center ${
        dark
          ? "border-slate-800 bg-slate-900/40 text-slate-300"
          : "border-slate-200 bg-white text-slate-700"
      }`}
    >
      <Inbox
        className={`h-6 w-6 ${dark ? "text-slate-500" : "text-slate-400"}`}
        aria-hidden="true"
      />
      <p className="text-sm font-semibold">{title}</p>
      {description && (
        <p className={`max-w-md text-xs ${dark ? "text-slate-400" : "text-slate-500"}`}>
          {description}
        </p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  dark = false,
}: {
  message: string;
  onRetry?: () => void;
  dark?: boolean;
}) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs ${
        dark
          ? "border-red-900/60 bg-red-950/40 text-red-200"
          : "border-red-200 bg-red-50 text-red-800"
      }`}
    >
      <div className="flex items-center gap-2">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <Button variant={dark ? "darkSecondary" : "secondary"} size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}
