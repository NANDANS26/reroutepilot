import { useCallback, useEffect, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import {
  BarBreakdown,
  EmptyState,
  ErrorState,
  LoadingState,
  MetricTile,
} from "../../components/ui";
import { fetchOpsAnalytics } from "../../services/opsApi";
import type { OpsAnalyticsResult } from "../../types/ops";

export function OpsAnalyticsPage() {
  const { auth, selectedBrandId } = useOpsAuth();
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [analytics, setAnalytics] = useState<OpsAnalyticsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!auth) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOpsAnalytics(auth.token, {
        brandId: selectedBrandId || undefined,
        dateFrom: dateFrom ? `${dateFrom}T00:00:00+05:30` : undefined,
        dateTo: dateTo ? `${dateTo}T23:59:59+05:30` : undefined,
        reasonCode: reasonCode || undefined,
      });
      setAnalytics(res.analytics);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load analytics.");
    } finally {
      setLoading(false);
    }
  }, [auth, selectedBrandId, dateFrom, dateTo, reasonCode]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !analytics) {
    return <LoadingState label="Calculating verified analytics..." />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={() => void load()} />;
  }

  if (!analytics) {
    return <EmptyState title="No analytics data available" />;
  }

  return (
    <div className="space-y-6">
      {/* IST Date & Reason Filters */}
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4 text-xs">
        <div>
          <label htmlFor="ana-from" className="block text-[11px] font-medium text-slate-600">
            From (IST)
          </label>
          <input
            id="ana-from"
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="mt-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
          />
        </div>
        <div>
          <label htmlFor="ana-to" className="block text-[11px] font-medium text-slate-600">
            To (IST)
          </label>
          <input
            id="ana-to"
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="mt-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
          />
        </div>
        <div>
          <label htmlFor="ana-reason" className="block text-[11px] font-medium text-slate-600">
            NDR Reason
          </label>
          <select
            id="ana-reason"
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value)}
            className="mt-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="">All reasons</option>
            <option value="CUSTOMER_NOT_REACHABLE">Customer not reachable</option>
            <option value="ADDRESS_ISSUE">Address issue</option>
            <option value="COD_NOT_READY">COD not ready</option>
            <option value="FUTURE_DELIVERY_REQUESTED">Future delivery requested</option>
            <option value="CUSTOMER_REFUSED">Customer refused</option>
          </select>
        </div>
      </div>

      {/* Primary Metrics */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricTile
          label="Total NDR Shipments"
          value={analytics.totalNdrShipments}
          hint="Unique shipments with at least one NDR"
        />
        <MetricTile
          label="Customers Contacted"
          value={analytics.customersContacted}
          hint="Shipments with verified outbound contact"
          tone="info"
        />
        <MetricTile
          label="Reattempts Scheduled"
          value={analytics.reattemptsScheduled}
          hint="Scheduled reattempts (not physical delivery)"
          tone="info"
        />
        <MetricTile
          label="Verified Physical Deliveries"
          value={analytics.physicallyDelivered}
          hint={
            analytics.verifiedDeliveryRatePercent === null
              ? "Delivery rate unavailable without carrier confirmation"
              : `${analytics.verifiedDeliveryRatePercent}% verified delivery rate`
          }
          tone="success"
        />
        <MetricTile
          label="Address Updates Completed"
          value={analytics.addressUpdatesCompleted}
        />
        <MetricTile
          label="Prepaid Switches Completed"
          value={analytics.prepaidSwitchesCompleted}
        />
        <MetricTile
          label="RTO Initiated / Confirmed"
          value={`${analytics.rtoInitiated} / ${analytics.rtoConfirmed}`}
          tone="danger"
        />
        <MetricTile
          label="Human Takeover Rate"
          value={
            analytics.humanTakeoverRatePercent === null
              ? "—"
              : `${analytics.humanTakeoverRatePercent}%`
          }
          hint={`${analytics.humanTakeoverCount} total escalations`}
          tone="warning"
        />
      </section>

      {/* Distributions */}
      <div className="grid gap-5 lg:grid-cols-3">
        <BarBreakdown
          title="NDR Reason Distribution"
          items={analytics.ndrReasonBreakdown.map((r) => ({
            label: r.reasonCode,
            count: r.count,
          }))}
          barClassName="bg-blue-600"
        />
        <BarBreakdown
          title="Shipment Status Distribution"
          items={analytics.shipmentStatusBreakdown.map((s) => ({
            label: s.status,
            count: s.count,
          }))}
          barClassName="bg-emerald-600"
        />
        <BarBreakdown
          title="Conversation Status Distribution"
          items={analytics.conversationStatusBreakdown.map((c) => ({
            label: c.status,
            count: c.count,
          }))}
          barClassName="bg-slate-700"
        />
      </div>

      {/* TMS Operations & Reminders */}
      <div className="grid gap-5 lg:grid-cols-2">
        <BarBreakdown
          title="TMS Operations by Status"
          items={Object.entries(analytics.operationsByStatus).map(([status, count]) => ({
            label: status,
            count,
          }))}
          barClassName="bg-amber-600"
        />
        <BarBreakdown
          title="Reminder Jobs"
          items={[
            { label: "SCHEDULED", count: analytics.reminders.scheduled },
            { label: "COMPLETED", count: analytics.reminders.completed },
            { label: "FAILED", count: analytics.reminders.failed },
            { label: "CANCELLED", count: analytics.reminders.cancelled },
          ]}
          barClassName="bg-blue-500"
        />
      </div>
    </div>
  );
}
