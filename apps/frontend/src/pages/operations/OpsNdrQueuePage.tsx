import { useCallback, useEffect, useRef, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import { ApiClientError } from "../../services/api";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Pagination,
  StatusBadge,
  formatFriendlyLabel,
} from "../../components/ui";
import {
  fetchOpsNdrSyncStatus,
  fetchOpsShipments,
  triggerOpsNdrSync,
} from "../../services/opsApi";
import type {
  OpsNdrSyncStatus,
  OpsShipmentListItem,
  PaginatedResponse,
} from "../../types/ops";

const REASON_OPTIONS = [
  { value: "", label: "All reasons" },
  { value: "CUSTOMER_NOT_REACHABLE", label: "Customer not reachable" },
  { value: "ADDRESS_ISSUE", label: "Address issue" },
  { value: "COD_NOT_READY", label: "COD not ready" },
  { value: "FUTURE_DELIVERY_REQUESTED", label: "Future delivery requested" },
  { value: "CUSTOMER_REFUSED", label: "Customer refused" },
  { value: "OTHER", label: "Other" },
];

const STATUS_OPTIONS = [
  { value: "", label: "All recovery statuses" },
  { value: "NDR_OPEN", label: "NDR Open" },
  { value: "REATTEMPT_SCHEDULED", label: "Reattempt Scheduled" },
  { value: "ADDRESS_UPDATED", label: "Address Updated" },
  { value: "PREPAID_SWITCHED", label: "Switched to Prepaid" },
  { value: "DELIVERED", label: "Delivered" },
  { value: "RTO_INITIATED", label: "RTO Initiated" },
];

export function OpsNdrQueuePage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { auth, selectedBrandId, expireSession } = useOpsAuth();
  const [search, setSearch] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [shipmentStatus, setShipmentStatus] = useState("");
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<OpsShipmentListItem> | null>(null);
  const [syncStatus, setSyncStatus] = useState<OpsNdrSyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    if (!auth) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [res, syncRes] = await Promise.all([
        fetchOpsShipments(auth.token, {
          brandId: selectedBrandId || undefined,
          search: search.trim() || undefined,
          reasonCode: reasonCode || undefined,
          shipmentStatus: shipmentStatus || undefined,
          page,
          pageSize: 15,
          sortBy: "updatedAt",
          sortOrder,
        }),
        fetchOpsNdrSyncStatus(auth.token).catch(() => null),
      ]);
      if (seq !== requestSeqRef.current) return;
      setData(res);
      if (syncRes?.syncStatus) {
        setSyncStatus(syncRes.syncStatus);
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiClientError && err.statusCode === 401) {
        expireSession("Your operations session has expired. Please sign in again.");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load NDR queue.");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [auth, selectedBrandId, search, reasonCode, shipmentStatus, page, sortOrder, expireSession]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSyncFromTms = async () => {
    if (!auth) return;
    setSyncing(true);
    setSyncMessage(null);
    try {
      const res = await triggerOpsNdrSync(auth.token, {
        status: "open",
        maxPages: 4,
        perPage: 50,
      });
      setSyncStatus(res.syncStatus);
      if (res.result) {
        setSyncMessage(
          `Synced ${res.result.totalFetched} NDRs (${res.result.created} new, ${res.result.updated} updated).`
        );
      }
      await load();
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : "TMS sync failed.");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
        <input
          type="search"
          aria-label="Search NDR queue by AWB or city"
          value={search}
          onChange={(e) => {
            setPage(1);
            setSearch(e.target.value);
          }}
          placeholder="Search AWB, city, or pincode..."
          className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs sm:w-64"
        />
        <select
          aria-label="Filter by NDR reason"
          value={reasonCode}
          onChange={(e) => {
            setPage(1);
            setReasonCode(e.target.value);
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          {REASON_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by recovery status"
          value={shipmentStatus}
          onChange={(e) => {
            setPage(1);
            setShipmentStatus(e.target.value);
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort by event timestamp"
          value={sortOrder}
          onChange={(e) => setSortOrder(e.target.value as "desc" | "asc")}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="desc">Newest NDR first</option>
          <option value="asc">Oldest NDR first</option>
        </select>
        {syncStatus && (
          <div className="ml-auto flex items-center gap-2">
            {syncMessage && <span className="text-blue-700">{syncMessage}</span>}
            <Button
              variant="secondary"
              size="sm"
              disabled={!syncStatus.tmsConfigured || syncing || syncStatus.state === "RUNNING"}
              onClick={() => void handleSyncFromTms()}
            >
              {syncing ? "Syncing TMS..." : "Sync TMS"}
            </Button>
          </div>
        )}
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {loading && !data ? (
        <LoadingState label="Loading NDR queue..." />
      ) : !data?.items || data.items.length === 0 ? (
        <EmptyState
          title="No NDR events match your filters"
          description={
            syncStatus?.tmsConfigured
              ? "Adjust your filters or sync live NDR records from the hosted TMS."
              : "Adjust your search query, reason filter, or brand selection."
          }
          action={
            syncStatus?.tmsConfigured ? (
              <Button
                variant="primary"
                size="sm"
                disabled={syncing}
                onClick={() => void handleSyncFromTms()}
              >
                {syncing ? "Syncing..." : "Sync from TMS"}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div
            tabIndex={0}
            role="region"
            aria-label="NDR queue table"
            className="table-wrapper"
          >
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">AWB</th>
                  <th className="px-4 py-3">Brand</th>
                  <th className="px-4 py-3">NDR Reason</th>
                  <th className="px-4 py-3">Attempt</th>
                  <th className="px-4 py-3">Payment Mode</th>
                  <th className="px-4 py-3">Recovery Status</th>
                  <th className="px-4 py-3">Event Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => onNavigate(`/ops/shipments/${encodeURIComponent(row.awb)}`)}
                    className="cursor-pointer hover:bg-slate-50"
                  >
                    <td className="px-4 py-3 font-mono font-semibold text-blue-700">{row.awb}</td>
                    <td className="px-4 py-3 text-slate-700">{row.brandName}</td>
                    <td className="px-4 py-3 text-slate-800">
                      {formatFriendlyLabel(row.latestNdrReason)}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-slate-700">
                      {row.latestAttemptNo ? `#${row.latestAttemptNo}` : "—"}
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {row.paymentMode}
                      {row.codAmount ? ` · ₹${row.codAmount}` : ""}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={row.shipmentStatus} />
                    </td>
                    <td className="px-4 py-3 tabular-nums text-slate-500">
                      {row.latestAttemptAt ? new Date(row.latestAttemptAt).toLocaleString() : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            page={data.page}
            totalPages={data.totalPages}
            total={data.total}
            onPageChange={setPage}
          />
        </div>
      )}
    </div>
  );
}
