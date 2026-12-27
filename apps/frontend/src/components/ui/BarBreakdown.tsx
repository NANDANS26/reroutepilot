import { formatFriendlyLabel } from "./Badge";

export function BarBreakdown({
  title,
  items,
  emptyLabel = "No records available.",
  barClassName = "bg-blue-600",
}: {
  title: string;
  items: Array<{ label: string; count: number }>;
  emptyLabel?: string;
  barClassName?: string;
}) {
  const maxCount = items.reduce((max, item) => Math.max(max, item.count), 0);

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      {items.length === 0 || maxCount === 0 ? (
        <p className="mt-3 text-xs text-slate-500">{emptyLabel}</p>
      ) : (
        <div className="mt-3 space-y-2.5">
          {items.map((item) => {
            const widthPercent = Math.max(4, Math.round((item.count / maxCount) * 100));
            return (
              <div key={item.label} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-slate-700">
                    {formatFriendlyLabel(item.label)}
                  </span>
                  <span className="font-semibold tabular-nums text-slate-900">{item.count}</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={`h-full rounded-full ${barClassName}`}
                    style={{ width: `${widthPercent}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
