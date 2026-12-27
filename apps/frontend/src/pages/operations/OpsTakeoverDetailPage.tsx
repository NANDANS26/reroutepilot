import { useCallback, useEffect, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  LoadingState,
  StatusBadge,
  formatFriendlyLabel,
} from "../../components/ui";
import {
  assignOpsTakeover,
  fetchOpsShipmentDetail,
  fetchOpsTakeovers,
  resolveOpsTakeover,
  resumeOpsConversationAutomation,
} from "../../services/opsApi";
import type { OpsShipmentDetail, OpsTakeoverListItem } from "../../types/ops";

export function OpsTakeoverDetailPage({
  takeoverId,
  onNavigate,
}: {
  takeoverId: string;
  onNavigate: (path: string) => void;
}) {
  const { auth } = useOpsAuth();
  const [takeover, setTakeover] = useState<OpsTakeoverListItem | null>(null);
  const [shipment, setShipment] = useState<OpsShipmentDetail | null>(null);
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmResolveOpen, setConfirmResolveOpen] = useState(false);
  const [resolveCloseMode, setResolveCloseMode] = useState(false);

  const load = useCallback(async () => {
    if (!auth) return;
    setLoading(true);
    setError(null);
    try {
      const list = await fetchOpsTakeovers(auth.token, { page: 1, pageSize: 50 });
      const found = list.items.find((item) => item.id === takeoverId) ?? null;
      setTakeover(found);
      if (found) {
        const detail = await fetchOpsShipmentDetail(auth.token, found.shipmentId);
        setShipment(detail.shipment);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load takeover details.");
    } finally {
      setLoading(false);
    }
  }, [auth, takeoverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAssign = async () => {
    if (!auth || !takeover) return;
    setBusy(true);
    setError(null);
    try {
      const res = await assignOpsTakeover(auth.token, takeover.id, auth.operator.operatorId);
      setTakeover(res.takeover);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to assign takeover.");
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async () => {
    if (!auth || !takeover) return;
    setBusy(true);
    setError(null);
    try {
      const res = await resolveOpsTakeover(auth.token, takeover.id, {
        resolutionNotes: notes.trim() || undefined,
        close: resolveCloseMode,
      });
      setTakeover(res.takeover);
      setConfirmResolveOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resolve takeover.");
    } finally {
      setBusy(false);
    }
  };

  const handleResumeAi = async () => {
    if (!auth || !takeover) return;
    setBusy(true);
    setError(null);
    try {
      await resumeOpsConversationAutomation(auth.token, takeover.conversationId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resume AI automation.");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !takeover) {
    return <LoadingState label="Loading takeover case..." />;
  }

  if (error && !takeover) {
    return <ErrorState message={error} onRetry={() => void load()} />;
  }

  if (!takeover) {
    return (
      <EmptyState
        title="Takeover case not found"
        action={
          <Button variant="secondary" size="sm" onClick={() => onNavigate("/ops/takeovers")}>
            Back to Takeovers
          </Button>
        }
      />
    );
  }

  const isClosedOrResolved = takeover.status === "RESOLVED" || takeover.status === "CLOSED";

  return (
    <div className="space-y-5">
      {error && <ErrorState message={error} />}

      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-mono text-lg font-semibold text-slate-900">{takeover.awb}</h2>
              <StatusBadge status={takeover.status} />
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Escalation reason: <strong className="text-slate-900">{takeover.reason}</strong>
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              Assigned operator: {takeover.operatorRef ?? "Unassigned"} · Started{" "}
              {new Date(takeover.startedAt).toLocaleString()}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {!isClosedOrResolved && (
              <>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleAssign()}>
                  Assign to Me
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setResolveCloseMode(false);
                    setConfirmResolveOpen(true);
                  }}
                >
                  Resolve Case
                </Button>
              </>
            )}
            {takeover.isAiPaused && !shipment?.isOptedOut && (
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleResumeAi()}>
                Resume AI Automation
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onNavigate(`/ops/shipments/${encodeURIComponent(takeover.awb)}`)}
            >
              Inspect Shipment
            </Button>
          </div>
        </div>
      </section>

      {shipment && (
        <div className="grid gap-5 lg:grid-cols-12">
          <section className="lg:col-span-7 rounded-lg border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Conversation Evidence</h3>
            {shipment.latestConversation ? (
              <div className="space-y-2.5 max-h-96 overflow-y-auto">
                {shipment.latestConversation.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      m.senderType === "CUSTOMER"
                        ? "border-blue-200 bg-blue-50/70"
                        : "border-slate-200 bg-slate-50"
                    }`}
                  >
                    <p className="text-[11px] font-semibold text-slate-700">
                      {formatFriendlyLabel(m.senderType)} ·{" "}
                      <span className="font-normal text-slate-500">
                        {new Date(m.createdAt).toLocaleString()}
                      </span>
                    </p>
                    <p className="mt-1 text-slate-900">{m.content}</p>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="No conversation messages recorded" />
            )}
          </section>

          <aside className="lg:col-span-5 space-y-4">
            <div className="rounded-lg border border-slate-200 bg-white p-5 text-xs space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">Shipment &amp; Policy State</h3>
              <p>
                <span className="text-slate-500">Customer:</span>{" "}
                {shipment.customerDisplayName ?? "Customer"} ({shipment.maskedPhone})
              </p>
              <p>
                <span className="text-slate-500">Shipment Status:</span>{" "}
                <StatusBadge status={shipment.status} />
              </p>
              <p>
                <span className="text-slate-500">Opt-out:</span>{" "}
                {shipment.isOptedOut ? "Opted out (AI permanently blocked)" : "Subscribed"}
              </p>
              <p>
                <span className="text-slate-500">AI Automation:</span>{" "}
                {takeover.isAiPaused ? "Paused" : "Active"}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 text-xs space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">Previous TMS Operations</h3>
              {shipment.operations.length === 0 ? (
                <p className="text-slate-500">No TMS operations attempted yet.</p>
              ) : (
                <ul className="space-y-2">
                  {shipment.operations.map((op) => (
                    <li
                      key={op.id}
                      className="flex items-center justify-between gap-2 rounded border border-slate-100 bg-slate-50 px-3 py-2"
                    >
                      <span className="font-medium">
                        {formatFriendlyLabel(op.operationType)}
                      </span>
                      <StatusBadge status={op.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      )}

      <Dialog
        open={confirmResolveOpen}
        onClose={() => setConfirmResolveOpen(false)}
        title="Resolve Human Takeover"
        description={`Confirm resolution for shipment ${takeover.awb}.`}
      >
        <div className="space-y-4 text-xs">
          <div>
            <label htmlFor="tk-notes" className="block font-medium text-slate-700">
              Resolution Notes
            </label>
            <textarea
              id="tk-notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Summarize operator resolution or customer instruction..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <label className="flex items-center gap-2 text-slate-700">
            <input
              type="checkbox"
              checked={resolveCloseMode}
              onChange={(e) => setResolveCloseMode(e.target.checked)}
            />
            Mark conversation closed after resolving
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              autoFocus
              onClick={() => setConfirmResolveOpen(false)}
            >
              Cancel
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void handleResolve()}>
              {busy ? "Saving..." : "Confirm Resolution"}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
