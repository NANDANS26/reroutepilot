import type { ReactNode } from "react";

export function MetricTile({
  label,
  value,
  hint,
  tone = "neutral",
  rightSlot,
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: "neutral" | "info" | "success" | "warning" | "danger";
  rightSlot?: ReactNode;
}) {
  const accentMap = {
    neutral: "text-slate-900",
    info: "text-blue-700",
    success: "text-emerald-700",
    warning: "text-amber-700",
    danger: "text-red-700",
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-slate-500">{label}</p>
        {rightSlot}
      </div>
      <p className={`mt-1.5 text-2xl font-semibold tracking-tight tabular-nums ${accentMap[tone]}`}>
        {value}
      </p>
      {hint && <p className="mt-1 text-[11px] leading-snug text-slate-500">{hint}</p>}
    </div>
  );
}
