import { formatFriendlyLabel } from "./Badge";

export interface TimelineEntry {
  id?: string;
  eventType: string;
  description: string;
  actorType?: string;
  occurredAt: string;
}

export function Timeline({
  entries,
  dark = false,
}: {
  entries: TimelineEntry[];
  dark?: boolean;
}) {
  if (entries.length === 0) {
    return (
      <p className={`text-xs ${dark ? "text-slate-400" : "text-slate-500"}`}>
        No timeline events recorded yet.
      </p>
    );
  }

  return (
    <ol className="space-y-3">
      {entries.map((item, idx) => (
        <li
          key={item.id ?? `${item.eventType}-${item.occurredAt}-${idx}`}
          className={`relative border-l-2 pl-4 pb-1 ${
            dark ? "border-slate-700" : "border-slate-200"
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute -left-[5px] top-1.5 h-2 w-2 rounded-full ${
              dark ? "bg-cyan-400" : "bg-blue-600"
            }`}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`text-xs font-semibold ${dark ? "text-slate-100" : "text-slate-900"}`}
            >
              {formatFriendlyLabel(item.eventType)}
            </span>
            <time
              dateTime={item.occurredAt}
              className={`text-[11px] tabular-nums ${
                dark ? "text-slate-400" : "text-slate-500"
              }`}
            >
              {new Date(item.occurredAt).toLocaleString()}
            </time>
          </div>
          <p className={`mt-0.5 text-xs ${dark ? "text-slate-300" : "text-slate-600"}`}>
            {item.description}
          </p>
          {item.actorType && (
            <p className={`mt-0.5 text-[11px] ${dark ? "text-slate-500" : "text-slate-400"}`}>
              Source: {formatFriendlyLabel(item.actorType)}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}
