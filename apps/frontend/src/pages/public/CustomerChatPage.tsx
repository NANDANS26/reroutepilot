import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Package } from "lucide-react";
import { CustomerChatExperience } from "../../components/chat/CustomerChatExperience";
import { Button, ErrorState } from "../../components/ui";
import {
  createDemoChatSession,
  fetchCustomerChat,
  requestCustomerHumanTakeover,
  sendCustomerChatMessage,
} from "../../services/chatApi";
import type { CustomerChatView, DemoScenarioId, LanguageCode } from "../../types/chat";

interface FragmentCredentials {
  conversationId: string;
  accessToken: string;
}

function readFragmentCredentials(): FragmentCredentials | null {
  if (typeof window === "undefined") return null;
  const rawHash = window.location.hash.replace(/^#/, "");
  if (!rawHash) return null;
  const params = new URLSearchParams(rawHash);
  const c = params.get("c")?.trim();
  const t = params.get("t")?.trim();
  if (!c || !t) return null;
  return { conversationId: c, accessToken: t };
}

function clearFragmentFromUrl(): void {
  if (typeof window !== "undefined" && window.location.hash) {
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", cleanUrl);
  }
}

export function CustomerChatPage({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const [credentials, setCredentials] = useState<FragmentCredentials | null>(() =>
    readFragmentCredentials()
  );
  const [view, setView] = useState<CustomerChatView | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(credentials));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConversation = useCallback(async (creds: FragmentCredentials) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchCustomerChat(creds.conversationId, creds.accessToken);
      setView(res.view);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "This delivery conversation link is invalid or expired."
      );
      setView(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (credentials) {
      clearFragmentFromUrl();
      if (!view || view.conversationId !== credentials.conversationId) {
        void loadConversation(credentials);
      }
    }
  }, [credentials, view, loadConversation]);

  const sendMessageText = useCallback(
    async (text: string) => {
      if (!credentials || !text.trim() || sending) return;
      setSending(true);
      setError(null);
      try {
        const res = await sendCustomerChatMessage({
          conversationId: credentials.conversationId,
          accessToken: credentials.accessToken,
          message: text.trim(),
          clientMessageId: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        setView(res.view);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to send message.");
      } finally {
        setSending(false);
      }
    },
    [credentials, sending]
  );

  const handleStartSampleChat = async (scenario: DemoScenarioId, language: LanguageCode) => {
    setLoading(true);
    setError(null);
    try {
      const created = await createDemoChatSession({ scenario, language });
      setCredentials({
        conversationId: created.view.conversationId,
        accessToken: created.accessToken,
      });
      setView(created.view);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start customer chat session.");
    } finally {
      setLoading(false);
    }
  };

  const handleTakeover = async () => {
    if (!credentials || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await requestCustomerHumanTakeover({
        conversationId: credentials.conversationId,
        accessToken: credentials.accessToken,
        reason: "Customer requested human support",
      });
      setView(res.view);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not request human support.");
    } finally {
      setSending(false);
    }
  };

  if (!credentials && !loading && !view) {
    return (
      <div className="bg-[#060b16] py-12 px-4 text-slate-100">
        <div className="mx-auto max-w-lg rounded-xl border border-slate-800 bg-[#0a1122] p-6 shadow-xl sm:p-8">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Package className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="text-base font-semibold text-white">Customer Delivery Recovery</h1>
              <p className="text-xs text-slate-400">
                Open a contextual recovery link or start a sample customer session.
              </p>
            </div>
          </div>

          {error && (
            <div className="mt-4">
              <ErrorState message={error} dark />
            </div>
          )}

          <div className="mt-6 space-y-2.5">
            <Button
              variant="darkPrimary"
              className="w-full justify-between"
              onClick={() => void handleStartSampleChat("CUSTOMER_NOT_REACHABLE", "EN")}
            >
              <span>Start Sample Delivery Chat (English)</span>
              <span>→</span>
            </Button>
            <Button
              variant="darkSecondary"
              className="w-full justify-between"
              onClick={() => void handleStartSampleChat("ADDRESS_ISSUE", "HINGLISH")}
            >
              <span>Address Update Chat (Hinglish)</span>
              <span>→</span>
            </Button>
            <Button
              variant="darkSecondary"
              className="w-full justify-between"
              onClick={() => void handleStartSampleChat("COD_NOT_READY", "HI")}
            >
              <span>COD Payment Chat (Hindi)</span>
              <span>→</span>
            </Button>
          </div>

          {onNavigate && (
            <div className="mt-6 border-t border-slate-800 pt-4 text-center">
              <a
                href="/demo"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate("/demo");
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-300 hover:text-cyan-200"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Return to Guided Product Demo
              </a>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="bg-[#060b16] py-8 px-4 text-slate-100">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              ReRoutePilot Customer Conversation
            </p>
            <h1 className="mt-0.5 text-xl font-semibold text-white">
              {view ? `Shipment ${view.shipment.awb}` : "Delivery Recovery Conversation"}
            </h1>
          </div>
          {onNavigate && (
            <Button
              variant="darkSecondary"
              size="sm"
              onClick={() => {
                if (credentials && view?.isDemo) {
                  onNavigate(
                    `/demo#c=${encodeURIComponent(credentials.conversationId)}&t=${encodeURIComponent(
                      credentials.accessToken
                    )}`
                  );
                } else {
                  onNavigate("/demo");
                }
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to Shipment Journey
            </Button>
          )}
        </div>

        <CustomerChatExperience
          view={view}
          loading={loading}
          sending={sending}
          error={error}
          onSendMessage={sendMessageText}
          onRequestHumanTakeover={handleTakeover}
        />
      </div>
    </div>
  );
}
