import { useCallback, useEffect, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  MetricTile,
  StatusBadge,
  formatFriendlyLabel,
} from "../../components/ui";
import {
  fetchOpsOverview,
  fetchOpsShipments,
  fetchOpsTakeovers,
  fetchOpsTimeline,
} from "../../services/opsApi";
import type {
  OpsOverviewMetrics,
  OpsShipmentListItem,
  OpsTakeoverListItem,
  OpsTimelineItem,
} from "../../types/ops";

export function OpsOverviewPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { auth, selectedBrandId } = useOpsAuth();
  const [metrics, setMetrics] = useState<OpsOverviewMetrics | null>(null);
  const [exceptions, setExceptions] = useState<OpsShipmentListItem[]>([]);
  const [takeovers, setTakeovers] = useState<OpsTakeoverListItem[]>([]);
  const [timeline, setTimeline] = useState<OpsTimelineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!auth) return;
    setLoading(true);
    setError(null);
    try {
      const [overviewRes, shipmentsRes, takeoversRes, timelineRes] = await Promise.all([
        fetchOpsOverview(auth.token, selectedBrandId || undefined),
        fetchOpsShipments(auth.token, {
          brandId: selectedBrandId || undefined,
          page: 1,
          pageSize: 6,
          sortBy: "updatedAt",
          sortOrder: "desc",
        }),
        fetchOpsTakeovers(auth.token, {
          brandId: selectedBrandId || undefined,
          page: 1,
          pageSize: 5,
        }),
        fetchOpsTimeline(auth.token, {
          brandId: selectedBrandId || undefined,
          page: 1,
          pageSize: 6,
        }),
      ]);
      setMetrics(overviewRes.metrics);
      setExceptions(shipmentsRes.items ?? []);
      setTakeovers(takeoversRes.items ?? []);
      setTimeline(timelineRes.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load operations overview.");
    } finally {
      setLoading(false);
    }
  }, [auth, selectedBrandId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !metrics) {
    return <LoadingState label="Loading operations overview..." />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={() => void load()} />;
  }

  if (!metrics) {
    return <EmptyState title="No operational metrics available" />;
  }

  return (
    <div className="space-y-6">
      {/* Metric Summary */}
      <section aria-label="Key operational metrics" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <MetricTile
          label="Open NDRs"
          value={metrics.totalNdrShipments}
          hint="Unique shipments with NDR"
        />
        <MetricTile
          label="Customers Contacted"
          value={metrics.customersContacted}
          hint="Verified outbound contact"
          tone="info"
        />
        <MetricTile
          label="Reattempts Scheduled"
          value={metrics.reattemptsScheduled}
          hint="Not yet delivered"
          tone="info"
        />
        <MetricTile
          label="Verified Deliveries"
          value={metrics.physicallyDelivered}
          hint={
            metrics.verifiedDeliveryRatePercent === null
              ? "Delivery rate pending verification"
              : `${metrics.verifiedDeliveryRatePercent}% verified rate`
          }
          tone="success"
        />
        <MetricTile
          label="Pending Outcomes"
          value={metrics.rescueOutcomesPendingVerification}
          hint={`${metrics.failedOrUnknownOperations} failed/unconfirmed ops`}
          tone="warning"
        />
        <MetricTile
          label="Human Takeovers"
          value={metrics.pendingHumanTakeovers}
          hint="Open escalations"
          tone={metrics.pendingHumanTakeovers > 0 ? "danger" : "neutral"}
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Recent NDR Shipments */}
        <section className="lg:col-span-7 rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Recent NDR Activity</h2>
              <p className="text-xs text-slate-500">Latest shipments requiring monitoring or action</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => onNavigate("/ops/ndr")}>
              Open NDR Queue
            </Button>
          </div>

          {exceptions.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No NDR shipments found" description="Try clearing brand filters." />
            </div>
          ) : (
            <div className="table-wrapper">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">AWB</th>
                    <th className="px-4 py-2.5">Brand</th>
                    <th className="px-4 py-2.5">NDR Reason</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {exceptions.map((row) => (
                    <tr
                      key={row.id}
                      onClick={() => onNavigate(`/ops/shipments/${encodeURIComponent(row.awb)}`)}
                      className="cursor-pointer hover:bg-slate-50"
                    >
                      <td className="px-4 py-2.5 font-mono font-semibold text-blue-700">
                        {row.awb}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{row.brandName}</td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {formatFriendlyLabel(row.latestNdrReason)}
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={row.shipmentStatus} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Human Takeover Queue Preview */}
        <section className="lg:col-span-5 rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Human Takeover Queue</h2>
              <p className="text-xs text-slate-500">Escalated cases awaiting operator review</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => onNavigate("/ops/takeovers")}>
              View All
            </Button>
          </div>

          {takeovers.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No active takeovers" description="Escalated cases appear here." />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {takeovers.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/ops/takeovers/${encodeURIComponent(item.id)}`)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-semibold text-slate-900">{item.awb}</p>
                      <p className="mt-0.5 truncate text-slate-500">{item.reason}</p>
                    </div>
                    <StatusBadge status={item.status} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Recent Shipment Updates */}
      <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Recent Shipment Updates</h2>
            <p className="text-xs text-slate-500">Latest recorded backend &amp; TMS events</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => onNavigate("/ops/shipments")}>
            All Shipments
          </Button>
        </div>
        {timeline.length === 0 ? (
          <div className="p-6">
            <EmptyState title="No recent timeline events" />
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {timeline.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onNavigate(`/ops/shipments/${encodeURIComponent(ev.awb)}`)}
                    className="font-mono font-semibold text-blue-700 hover:underline"
                  >
                    {ev.awb}
                  </button>
                  <span className="mx-2 text-slate-300">·</span>
                  <span className="font-medium text-slate-800">
                    {formatFriendlyLabel(ev.eventType)}
                  </span>
                  <p className="mt-0.5 text-slate-500">{ev.description}</p>
                </div>
                <time className="text-[11px] tabular-nums text-slate-400">
                  {new Date(ev.occurredAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
