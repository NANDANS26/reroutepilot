import { useCallback, useEffect, useRef, useState } from "react";
import { useOpsAuth } from "../../app/OpsAuthContext";
import { ApiClientError } from "../../services/api";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Pagination,
  StatusBadge,
} from "../../components/ui";
import { fetchOpsTakeovers } from "../../services/opsApi";
import type { OpsTakeoverListItem, PaginatedResponse } from "../../types/ops";

export function OpsTakeoversPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { auth, selectedBrandId, expireSession } = useOpsAuth();
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<OpsTakeoverListItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    if (!auth) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOpsTakeovers(auth.token, {
        brandId: selectedBrandId || undefined,
        status: status || undefined,
        page,
        pageSize: 15,
      });
      if (seq !== requestSeqRef.current) return;
      setData(res);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiClientError && err.statusCode === 401) {
        expireSession("Your operations session has expired. Please sign in again.");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load human takeovers.");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [auth, selectedBrandId, status, page, expireSession]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
        <select
          aria-label="Filter takeovers by status"
          value={status}
          onChange={(e) => {
            setPage(1);
            setStatus(e.target.value);
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="">All takeover statuses</option>
          <option value="REQUESTED">Requested</option>
          <option value="ASSIGNED">Assigned</option>
          <option value="IN_PROGRESS">In Progress</option>
          <option value="RESOLVED">Resolved</option>
          <option value="CLOSED">Closed</option>
        </select>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {loading && !data ? (
        <LoadingState label="Loading human takeover queue..." />
      ) : !data?.items || data.items.length === 0 ? (
        <EmptyState
          title="No human takeover cases"
          description="Escalated conversations appear here when a customer or policy triggers human intervention."
        />
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div tabIndex={0} role="region" aria-label="Human takeover queue" className="table-wrapper">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Case ID</th>
                  <th className="px-4 py-3">AWB</th>
                  <th className="px-4 py-3">Escalation Reason</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Assigned Operator</th>
                  <th className="px-4 py-3">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => onNavigate(`/ops/takeovers/${encodeURIComponent(row.id)}`)}
                    className="cursor-pointer hover:bg-slate-50"
                  >
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                      {row.id.slice(0, 12)}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-blue-700">{row.awb}</td>
                    <td className="px-4 py-3 text-slate-800">{row.reason}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="px-4 py-3 text-slate-600">{row.operatorRef ?? "Unassigned"}</td>
                    <td className="px-4 py-3 tabular-nums text-slate-500">
                      {new Date(row.startedAt).toLocaleString()}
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
