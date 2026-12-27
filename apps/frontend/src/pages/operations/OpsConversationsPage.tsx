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
  fetchOpsConversationDetail,
  fetchOpsConversations,
  resumeOpsConversationAutomation,
} from "../../services/opsApi";
import type {
  OpsConversationDetail,
  OpsConversationListItem,
  PaginatedResponse,
} from "../../types/ops";

export function OpsConversationsPage({
  selectedConversationId,
  onNavigate,
}: {
  selectedConversationId?: string;
  onNavigate: (path: string) => void;
}) {
  const { auth, selectedBrandId, expireSession } = useOpsAuth();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<PaginatedResponse<OpsConversationListItem> | null>(null);
  const [detail, setDetail] = useState<OpsConversationDetail | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const loadList = useCallback(async () => {
    if (!auth) return;
    const seq = ++listSeqRef.current;
    setLoadingList(true);
    setError(null);
    try {
      const res = await fetchOpsConversations(auth.token, {
        brandId: selectedBrandId || undefined,
        status: status || undefined,
        search: search.trim() || undefined,
        page,
        pageSize: 15,
      });
      if (seq !== listSeqRef.current) return;
      setList(res);
    } catch (err) {
      if (seq !== listSeqRef.current) return;
      if (err instanceof ApiClientError && err.statusCode === 401) {
        expireSession("Your operations session has expired. Please sign in again.");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load conversations.");
    } finally {
      if (seq === listSeqRef.current) {
        setLoadingList(false);
      }
    }
  }, [auth, selectedBrandId, status, search, page, expireSession]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const targetId = selectedConversationId ?? list?.items[0]?.id ?? null;

  const loadDetail = useCallback(
    async (convId: string) => {
      if (!auth) return;
      const seq = ++detailSeqRef.current;
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const res = await fetchOpsConversationDetail(auth.token, convId);
        if (seq !== detailSeqRef.current) return;
        setDetail(res.conversation);
      } catch (err) {
        if (seq !== detailSeqRef.current) return;
        if (err instanceof ApiClientError && err.statusCode === 401) {
          expireSession("Your operations session has expired. Please sign in again.");
          return;
        }
        setDetailError(err instanceof Error ? err.message : "Failed to load conversation detail.");
      } finally {
        if (seq === detailSeqRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [auth, expireSession]
  );

  useEffect(() => {
    if (!auth || !targetId) {
      detailSeqRef.current += 1;
      setDetail(null);
      setDetailError(null);
      setLoadingDetail(false);
      return;
    }
    void loadDetail(targetId);
  }, [auth, targetId, loadDetail]);

  const handleResumeAi = async () => {
    if (!auth || !detail) return;
    setResuming(true);
    try {
      await resumeOpsConversationAutomation(auth.token, detail.id);
      const updated = await fetchOpsConversationDetail(auth.token, detail.id);
      setDetail(updated.conversation);
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resume automation.");
    } finally {
      setResuming(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
        <input
          type="search"
          aria-label="Search conversations by AWB"
          value={search}
          onChange={(e) => {
            setPage(1);
            setSearch(e.target.value);
          }}
          placeholder="Search AWB or conversation..."
          className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs sm:w-64"
        />
        <select
          aria-label="Filter by conversation status"
          value={status}
          onChange={(e) => {
            setPage(1);
            setStatus(e.target.value);
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="">All statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="AWAITING_CONFIRMATION">Awaiting Confirmation</option>
          <option value="HUMAN_TAKEOVER">Human Takeover</option>
          <option value="RESOLVED">Resolved</option>
          <option value="OPTED_OUT">Opted Out</option>
        </select>
      </div>

      {error && <ErrorState message={error} onRetry={() => void loadList()} />}

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left: Conversation List */}
        <section className="lg:col-span-4 rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Conversations</h2>
          </div>
          {loadingList && !list ? (
            <div className="p-4">
              <LoadingState label="Loading conversations..." />
            </div>
          ) : !list?.items || list.items.length === 0 ? (
            <div className="p-4">
              <EmptyState title="No conversations found" />
            </div>
          ) : (
            <>
              <ul className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto text-xs">
                {list.items.map((item) => {
                  const selected = detail?.id === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate(`/ops/conversations/${encodeURIComponent(item.id)}`)
                        }
                        className={`block w-full px-4 py-3 text-left transition-colors ${
                          selected ? "bg-blue-50" : "hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-slate-900">{item.awb}</span>
                          <StatusBadge status={item.status} />
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500">
                          {item.brandName} · {item.messageCount} messages ·{" "}
                          {item.detectedLanguage ?? "EN"}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <Pagination
                page={list.page}
                totalPages={list.totalPages}
                total={list.total}
                onPageChange={setPage}
              />
            </>
          )}
        </section>

        {/* Centre: Selected Conversation */}
        <section className="lg:col-span-5 rounded-lg border border-slate-200 bg-white overflow-hidden flex flex-col">
          <div className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">
              {detail ? `Messages — ${detail.awb}` : "Select a conversation"}
            </h2>
          </div>
          {loadingDetail ? (
            <div className="p-6">
              <LoadingState label="Loading messages..." />
            </div>
          ) : detailError ? (
            <div className="p-6">
              <ErrorState
                message={detailError}
                onRetry={targetId ? () => void loadDetail(targetId) : undefined}
              />
            </div>
          ) : !detail ? (
            <div className="p-6">
              <EmptyState title="No conversation selected" />
            </div>
          ) : (
            <div className="flex-1 p-4 space-y-2.5 max-h-[580px] overflow-y-auto bg-slate-50/50">
              {detail.messages.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                    m.senderType === "CUSTOMER"
                      ? "border-blue-200 bg-blue-50/70 ml-6"
                      : "border-slate-200 bg-white mr-6"
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-semibold text-slate-700">
                      {formatFriendlyLabel(m.senderType)}
                    </span>
                    <time>{new Date(m.createdAt).toLocaleString()}</time>
                  </div>
                  <p className="mt-1 text-slate-900 whitespace-pre-wrap">{m.content}</p>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right: Shipment & Intelligence Context */}
        <aside className="lg:col-span-3 rounded-lg border border-slate-200 bg-white p-4 text-xs space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 border-b border-slate-200 pb-2.5">
            Shipment Context
          </h2>
          {!detail ? (
            <p className="text-slate-500">Select a conversation to view context.</p>
          ) : (
            <>
              <div className="space-y-2">
                <p>
                  <span className="text-slate-500">AWB:</span>{" "}
                  <button
                    type="button"
                    onClick={() => onNavigate(`/ops/shipments/${encodeURIComponent(detail.awb)}`)}
                    className="font-mono font-semibold text-blue-700 hover:underline"
                  >
                    {detail.awb}
                  </button>
                </p>
                <p>
                  <span className="text-slate-500">Brand:</span> {detail.brandName}
                </p>
                <p>
                  <span className="text-slate-500">Workflow State:</span>{" "}
                  {formatFriendlyLabel(detail.currentState)}
                </p>
                <p>
                  <span className="text-slate-500">Language:</span>{" "}
                  {detail.detectedLanguage ?? "Unknown"}
                </p>
                <p>
                  <span className="text-slate-500">AI Automation:</span>{" "}
                  {detail.isAiPaused ? "Paused" : "Active"}
                </p>
                <p>
                  <span className="text-slate-500">Opt-out:</span>{" "}
                  {detail.isOptedOut ? "Opted out" : "Subscribed"}
                </p>
              </div>

              {detail.state && (
                <div className="border-t border-slate-100 pt-3 space-y-1.5">
                  <p className="font-semibold text-slate-900">Captured Preferences</p>
                  <p className="text-slate-600">
                    Date: {detail.state.requestedDateIst ?? "—"}
                  </p>
                  <p className="text-slate-600">
                    Slot: {formatFriendlyLabel(detail.state.requestedSlot)}
                  </p>
                  <p className="text-slate-600">
                    Confirmed: {detail.state.isConfirmedByCustomer ? "Yes" : "No"}
                  </p>
                </div>
              )}

              <div className="border-t border-slate-100 pt-3 flex flex-col gap-2">
                {(detail.awb || detail.shipmentId) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      onNavigate(
                        `/ops/shipments/${encodeURIComponent(detail.awb || detail.shipmentId)}`
                      )
                    }
                  >
                    Inspect Shipment
                  </Button>
                )}
                {detail.isAiPaused && !detail.isOptedOut && (
                  detail.hasActiveTakeover ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onNavigate("/ops/takeovers")}
                    >
                      Resolve Takeover to Resume AI
                    </Button>
                  ) : (
                    <Button size="sm" disabled={resuming} onClick={() => void handleResumeAi()}>
                      {resuming ? "Resuming..." : "Resume AI Automation"}
                    </Button>
                  )
                )}
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
