import { useCallback, useEffect, useRef, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import { ApiClientError } from "../../services/api";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Pagination,
  StatusBadge,
  formatFriendlyLabel,
} from "../../components/ui";
import { fetchOpsShipments } from "../../services/opsApi";
import type { OpsShipmentListItem, PaginatedResponse } from "../../types/ops";

export function OpsShipmentsPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { auth, selectedBrandId, expireSession } = useOpsAuth();
  const [search, setSearch] = useState("");
  const [shipmentStatus, setShipmentStatus] = useState("");
  const [sortBy, setSortBy] = useState<"updatedAt" | "awb">("updatedAt");
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<OpsShipmentListItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    if (!auth) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOpsShipments(auth.token, {
        brandId: selectedBrandId || undefined,
        search: search.trim() || undefined,
        shipmentStatus: shipmentStatus || undefined,
        page,
        pageSize: 15,
        sortBy,
        sortOrder,
      });
      if (seq !== requestSeqRef.current) return;
      setData(res);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiClientError && err.statusCode === 401) {
        expireSession("Your operations session has expired. Please sign in again.");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load shipments.");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [auth, selectedBrandId, search, shipmentStatus, page, sortBy, sortOrder, expireSession]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
        <input
          type="search"
          aria-label="Search shipments by AWB or phone"
          value={search}
          onChange={(e) => {
            setPage(1);
            setSearch(e.target.value);
          }}
          placeholder="Search AWB, masked phone, or city..."
          className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs sm:w-64"
        />
        <select
          aria-label="Filter by shipment status"
          value={shipmentStatus}
          onChange={(e) => {
            setPage(1);
            setShipmentStatus(e.target.value);
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="">All shipment statuses</option>
          <option value="NDR_OPEN">NDR Open</option>
          <option value="REATTEMPT_SCHEDULED">Reattempt Scheduled</option>
          <option value="ADDRESS_UPDATED">Address Updated</option>
          <option value="PREPAID_SWITCHED">Switched to Prepaid</option>
          <option value="DELIVERED">Delivered (Verified)</option>
          <option value="RTO_INITIATED">RTO Initiated</option>
        </select>
        <select
          aria-label="Sort shipments"
          value={`${sortBy}:${sortOrder}`}
          onChange={(e) => {
            const [by, order] = e.target.value.split(":") as ["updatedAt" | "awb", "desc" | "asc"];
            setSortBy(by);
            setSortOrder(order);
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="updatedAt:desc">Recently updated</option>
          <option value="updatedAt:asc">Oldest updated</option>
          <option value="awb:asc">AWB (A → Z)</option>
        </select>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {loading && !data ? (
        <LoadingState label="Loading shipments..." />
      ) : !data?.items || data.items.length === 0 ? (
        <EmptyState title="No shipments found" description="Try adjusting your filters." />
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div tabIndex={0} role="region" aria-label="Shipments table" className="table-wrapper">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">AWB</th>
                  <th className="px-4 py-3">Brand</th>
                  <th className="px-4 py-3">Customer Reference</th>
                  <th className="px-4 py-3">Shipment Status</th>
                  <th className="px-4 py-3">Recovery Status</th>
                  <th className="px-4 py-3">Outcome Verification</th>
                  <th className="px-4 py-3">Last Updated</th>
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
                    <td className="px-4 py-3 text-slate-700">
                      {row.maskedPhone} · {row.city} ({row.pincode})
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={row.shipmentStatus} />
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {row.latestConversationStatus
                        ? formatFriendlyLabel(row.latestConversationStatus)
                        : "No conversation"}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {row.shipmentStatus === "DELIVERED"
                        ? "Verified delivered"
                        : "Pending carrier evidence"}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-slate-500">
                      {new Date(row.updatedAt).toLocaleString()}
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
