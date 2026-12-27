import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger" | "dark";

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-slate-100 text-slate-700 border-slate-200",
  info: "bg-blue-50 text-blue-700 border-blue-200",
  success: "bg-emerald-50 text-emerald-700 border-emerald-200",
  warning: "bg-amber-50 text-amber-800 border-amber-200",
  danger: "bg-red-50 text-red-700 border-red-200",
  dark: "bg-slate-800 text-slate-200 border-slate-700",
};

export function Badge({
  tone = "neutral",
  children,
  className = "",
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium leading-tight ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

const STATUS_LABEL_MAP: Record<string, { label: string; tone: BadgeTone }> = {
  DELIVERED: { label: "Delivered (Verified)", tone: "success" },
  SUCCEEDED: { label: "Completed", tone: "success" },
  RESOLVED: { label: "Resolved", tone: "success" },
  READY: { label: "Ready", tone: "success" },
  REATTEMPT_SCHEDULED: { label: "Reattempt Scheduled", tone: "info" },
  ADDRESS_UPDATED: { label: "Address Updated", tone: "info" },
  PREPAID_SWITCHED: { label: "Switched to Prepaid", tone: "info" },
  IN_PROGRESS: { label: "In Progress", tone: "info" },
  ASSIGNED: { label: "Assigned", tone: "info" },
  ACTIVE: { label: "Active", tone: "info" },
  PENDING: { label: "Pending", tone: "warning" },
  REQUESTED: { label: "Requested", tone: "warning" },
  AWAITING_CONFIRMATION: { label: "Awaiting Confirmation", tone: "warning" },
  UNKNOWN: { label: "Unconfirmed", tone: "warning" },
  NOT_READY: { label: "Not Ready", tone: "warning" },
  PENDING_EXTERNAL_DATA: { label: "Operational Promotion Pending", tone: "warning" },
  BLOCKED: { label: "Blocked", tone: "danger" },
  OPERATIONAL: { label: "Operational — Deterministic Scheduling", tone: "success" },
  DETERMINISTIC_PREFERENCE_ONLY: { label: "Operational — Deterministic Scheduling", tone: "success" },
  DRY_RUN_DEMO_TMS: { label: "Simulated TMS operation", tone: "warning" },
  FAILED: { label: "Failed", tone: "danger" },
  RTO_INITIATED: { label: "RTO Initiated", tone: "danger" },
  RTO_CONFIRMED: { label: "RTO Confirmed", tone: "danger" },
  OPTED_OUT: { label: "Opted Out", tone: "danger" },
  CLOSED: { label: "Closed", tone: "neutral" },
  RELEASED: { label: "Released", tone: "neutral" },
};

export function formatFriendlyLabel(value: string | null | undefined): string {
  if (!value) return "—";
  const mapped = STATUS_LABEL_MAP[value];
  if (mapped) return mapped.label;
  return value
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function StatusBadge({
  status,
  className = "",
}: {
  status: string | null | undefined;
  className?: string;
}) {
  if (!status) {
    return <Badge tone="neutral" className={className}>—</Badge>;
  }
  const mapped = STATUS_LABEL_MAP[status];
  if (mapped) {
    return (
      <Badge tone={mapped.tone} className={className}>
        {mapped.label}
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" className={className}>
      {formatFriendlyLabel(status)}
    </Badge>
  );
}
