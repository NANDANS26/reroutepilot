import { useCallback, useEffect, useRef, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import { ApiClientError } from "../../services/api";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  StatusBadge,
  Timeline,
  formatFriendlyLabel,
} from "../../components/ui";
import { fetchOpsShipmentDetail, fetchOpsShipments } from "../../services/opsApi";
import type { OpsShipmentDetail } from "../../types/ops";

type DetailTab = "overview" | "timeline" | "conversation" | "operations" | "takeovers";

export function OpsShipmentDetailPage({
  awb,
  onNavigate,
}: {
  awb: string;
  onNavigate: (path: string) => void;
}) {
  const { auth, expireSession } = useOpsAuth();
  const [detail, setDetail] = useState<OpsShipmentDetail | null>(null);
  const [tab, setTab] = useState<DetailTab>("overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    if (!auth) return;
    const seq = ++requestSeqRef.current;
    const cleanAwb = awb.trim();
    if (!cleanAwb || cleanAwb === "undefined" || cleanAwb === "null") {
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      // Resolve AWB to shipment ID if needed
      const list = await fetchOpsShipments(auth.token, { search: cleanAwb, page: 1, pageSize: 10 });
      if (seq !== requestSeqRef.current) return;
      const match =
        list.items.find((item) => item.awb.toLowerCase() === cleanAwb.toLowerCase()) ??
        list.items.find((item) => item.id === cleanAwb) ??
        list.items[0];
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        cleanAwb
      );
      if (!match && !isUuid) {
        setDetail(null);
        return;
      }
      const targetId = match ? match.id : cleanAwb;
      const res = await fetchOpsShipmentDetail(auth.token, targetId);
      if (seq !== requestSeqRef.current) return;
      setDetail(res.shipment);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiClientError && err.statusCode === 401) {
        expireSession("Your operations session has expired. Please sign in again.");
        return;
      }
      setError(err instanceof Error ? err.message : `Failed to load shipment ${cleanAwb}.`);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [auth, awb, expireSession]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !detail) {
    return <LoadingState label={`Loading shipment ${awb}...`} />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={() => void load()} />;
  }

  if (!detail) {
    return (
      <EmptyState
        title={`Shipment ${awb} not found`}
        action={
          <Button variant="secondary" size="sm" onClick={() => onNavigate("/ops/shipments")}>
            Back to Shipments
          </Button>
        }
      />
    );
  }

  const tabs: Array<{ id: DetailTab; label: string }> = [
    { id: "overview", label: "Overview & NDRs" },
    { id: "timeline", label: `Timeline (${detail.timeline.length})` },
    { id: "conversation", label: "Conversation & AI Decisions" },
    { id: "operations", label: `TMS Operations (${detail.operations.length})` },
    { id: "takeovers", label: `Human Takeovers (${detail.takeovers.length})` },
  ];

  return (
    <div className="space-y-5">
      {/* Header Summary */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-mono text-lg font-semibold text-slate-900">{detail.awb}</h2>
              <StatusBadge status={detail.status} />
              {detail.isOptedOut && <StatusBadge status="OPTED_OUT" />}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {detail.brandName} · {detail.paymentMode}
              {detail.codAmount ? ` (₹${detail.codAmount})` : ""} · Updated{" "}
              {new Date(detail.updatedAt).toLocaleString()}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {detail.latestConversation && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  onNavigate(
                    `/ops/conversations/${encodeURIComponent(detail.latestConversation!.id)}`
                  )
                }
              >
                Open Conversation
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => onNavigate("/ops/shipments")}>
              All Shipments
            </Button>
          </div>
        </div>

        <dl className="mt-5 grid gap-4 border-t border-slate-100 pt-4 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-slate-500">Customer</dt>
            <dd className="mt-1 font-medium text-slate-900">
              {detail.customerDisplayName ?? "Customer"} ({detail.maskedPhone})
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Destination</dt>
            <dd className="mt-1 font-medium text-slate-900">
              {detail.city}
              {detail.state ? `, ${detail.state}` : ""} — {detail.pincode}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Recovery Status</dt>
            <dd className="mt-1 font-medium text-slate-900">
              {detail.latestConversation
                ? formatFriendlyLabel(detail.latestConversation.currentState)
                : "No active recovery"}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Delivery outcome verification</dt>
            <dd className="mt-1 font-medium text-slate-900">
              {detail.status === "DELIVERED"
                ? "Verified Delivered"
                : "Pending authoritative delivery confirmation"}
            </dd>
          </div>
        </dl>
      </section>

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`border-b-2 px-4 py-2.5 text-xs font-medium transition-colors ${
              tab === t.id
                ? "border-blue-600 text-blue-700"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-900">NDR History</h3>
          </div>
          {detail.ndrEvents.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No NDR events recorded" />
            </div>
          ) : (
            <div className="table-wrapper">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Attempt</th>
                    <th className="px-4 py-2.5">Reason</th>
                    <th className="px-4 py-2.5">Courier Remark</th>
                    <th className="px-4 py-2.5">Processing</th>
                    <th className="px-4 py-2.5">Attempted At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detail.ndrEvents.map((ndr) => (
                    <tr key={ndr.id}>
                      <td className="px-4 py-2.5 font-semibold">#{ndr.attemptNo}</td>
                      <td className="px-4 py-2.5">{formatFriendlyLabel(ndr.reasonCode)}</td>
                      <td className="px-4 py-2.5 text-slate-600">{ndr.courierRemark ?? "—"}</td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={ndr.processingStatus} />
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-slate-500">
                        {new Date(ndr.attemptedAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === "timeline" && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <Timeline entries={detail.timeline} />
        </section>
      )}

      {tab === "conversation" && (
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
          {!detail.latestConversation ? (
            <EmptyState title="No customer conversation recorded for this shipment" />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 text-xs">
                <div>
                  <span className="font-semibold text-slate-900">
                    Conversation {detail.latestConversation.id}
                  </span>
                  <span className="ml-2 text-slate-500">
                    Language: {detail.latestConversation.detectedLanguage ?? "Unknown"}
                  </span>
                </div>
                <StatusBadge status={detail.latestConversation.status} />
              </div>

              {detail.latestConversation.state && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs grid gap-2 sm:grid-cols-3">
                  <div>
                    <span className="text-slate-500">Requested Date:</span>{" "}
                    <strong>{detail.latestConversation.state.requestedDateIst ?? "—"}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500">Requested Slot:</span>{" "}
                    <strong>
                      {formatFriendlyLabel(detail.latestConversation.state.requestedSlot)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-500">Customer Confirmed:</span>{" "}
                    <strong>
                      {detail.latestConversation.state.isConfirmedByCustomer ? "Yes" : "No"}
                    </strong>
                  </div>
                </div>
              )}

              <div className="space-y-2.5 max-h-96 overflow-y-auto">
                {detail.latestConversation.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                      m.senderType === "CUSTOMER"
                        ? "border-blue-200 bg-blue-50/60"
                        : "border-slate-200 bg-slate-50"
                    }`}
                  >
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span className="font-semibold text-slate-700">
                        {formatFriendlyLabel(m.senderType)}
                      </span>
                      <span>{new Date(m.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="mt-1 text-slate-900">{m.content}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {tab === "operations" && (
        <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          {detail.operations.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No TMS operations dispatched yet" />
            </div>
          ) : (
            <div className="table-wrapper">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Operation</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Attempts</th>
                    <th className="px-4 py-2.5">Idempotency Key</th>
                    <th className="px-4 py-2.5">Error</th>
                    <th className="px-4 py-2.5">Completed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detail.operations.map((op) => (
                    <tr key={op.id}>
                      <td className="px-4 py-2.5 font-medium">
                        {formatFriendlyLabel(op.operationType)}
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={op.status} />
                      </td>
                      <td className="px-4 py-2.5 tabular-nums">{op.attemptCount}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                        {op.idempotencyKey}
                      </td>
                      <td className="px-4 py-2.5 text-red-700">{op.lastErrorMessage ?? "—"}</td>
                      <td className="px-4 py-2.5 tabular-nums text-slate-500">
                        {op.completedAt ? new Date(op.completedAt).toLocaleString() : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === "takeovers" && (
        <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          {detail.takeovers.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No human takeovers recorded for this shipment" />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {detail.takeovers.map((tk) => (
                <li key={tk.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <p className="font-semibold text-slate-900">{tk.reason}</p>
                    <p className="mt-0.5 text-slate-500">
                      Started {new Date(tk.startedAt).toLocaleString()}
                      {tk.operatorRef ? ` · Operator: ${tk.operatorRef}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={tk.status} />
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onNavigate(`/ops/takeovers/${encodeURIComponent(tk.id)}`)}
                    >
                      Open Case
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
