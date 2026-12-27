import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Headset,
  Send,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type { CustomerChatView, DeliverySlot } from "../../types/chat";
import { Button, ErrorState, LoadingState } from "../ui";

const SLOT_LABELS: Record<DeliverySlot, string> = {
  MORNING: "Morning (9 AM – 1 PM)",
  AFTERNOON: "Afternoon (1 PM – 5 PM)",
  EVENING: "Evening (5 PM – 9 PM)",
};

function isSundayIso(isoDate: string): boolean {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return false;
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay() === 0;
}

export function CustomerChatExperience({
  view,
  loading,
  sending,
  error,
  onSendMessage,
  onRequestHumanTakeover,
  compact = false,
  headerAction,
}: {
  view: CustomerChatView | null;
  loading: boolean;
  sending: boolean;
  error: string | null;
  onSendMessage: (message: string) => Promise<void> | void;
  onRequestHumanTakeover?: () => Promise<void> | void;
  compact?: boolean;
  headerAction?: React.ReactNode;
}) {
  const [draft, setDraft] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [selectedDateIso, setSelectedDateIso] = useState("");
  const [selectedSlot, setSelectedSlot] = useState<DeliverySlot | "">("");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLandmark, setAddressLandmark] = useState("");
  const [addressCity, setAddressCity] = useState("");
  const [addressPincode, setAddressPincode] = useState("");
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof messagesEndRef.current?.scrollIntoView === "function") {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [view?.messages.length]);

  useEffect(() => {
    if (!view) return;
    if (view.structuredPrompt.kind === "REATTEMPT_SLOTS") {
      const firstValidDate =
        view.structuredPrompt.selectedDateIso && !isSundayIso(view.structuredPrompt.selectedDateIso)
          ? view.structuredPrompt.selectedDateIso
          : "";
      setSelectedDateIso(firstValidDate);
      setSelectedSlot(view.structuredPrompt.selectedSlot ?? "");
    } else if (view.structuredPrompt.kind === "ADDRESS_FORM") {
      setAddressLine1(view.structuredPrompt.line1 ?? "");
      setAddressLandmark(view.structuredPrompt.landmark ?? "");
      setAddressCity(view.structuredPrompt.city ?? "");
      setAddressPincode(view.structuredPrompt.pincode ?? "");
    }
  }, [view]);

  const statusBanner = useMemo(() => {
    if (!view) return null;
    if (view.optedOut) {
      return {
        tone: "border-red-500/30 bg-red-950/40 text-red-200",
        icon: XCircle,
        text: "You have opted out of delivery notifications for this shipment.",
      };
    }
    if (view.humanTakeover.active) {
      return {
        tone: "border-amber-500/30 bg-amber-950/40 text-amber-200",
        icon: Headset,
        text: "A delivery specialist has joined to assist you directly.",
      };
    }
    if (view.lastOperationOutcome) {
      if (view.lastOperationOutcome.status === "SUCCEEDED") {
        return {
          tone: "border-emerald-500/30 bg-emerald-950/40 text-emerald-200",
          icon: CheckCircle2,
          text: view.lastOperationOutcome.customerMessage,
        };
      }
      if (view.lastOperationOutcome.status === "FAILED") {
        return {
          tone: "border-red-500/30 bg-red-950/40 text-red-200",
          icon: ShieldAlert,
          text: view.lastOperationOutcome.customerMessage,
        };
      }
      return {
        tone: "border-amber-500/30 bg-amber-950/40 text-amber-200",
        icon: Clock,
        text: view.lastOperationOutcome.customerMessage,
      };
    }
    return null;
  }, [view]);

  const submitDraft = async () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setValidationError("Please enter a message before sending.");
      return;
    }
    if (sending) return;
    setValidationError(null);
    await onSendMessage(trimmed);
    setDraft("");
  };

  if (loading && !view) {
    return <LoadingState label="Loading delivery conversation..." dark />;
  }

  return (
    <div className="flex flex-col rounded-xl border border-slate-800 bg-[#0a1122] text-slate-100 overflow-hidden">
      {/* Unified ReRoutePilot Conversation Header */}
      <header className="border-b border-slate-800 bg-[#0f172a] px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-white">
                {view ? `${view.shipment.brandName} · Delivery Recovery` : "Delivery Recovery Chat"}
              </span>
              {view && (
                <span className="rounded-md border border-blue-500/30 bg-blue-950/60 px-2 py-0.5 font-mono text-[11px] font-medium text-cyan-300">
                  {view.shipment.awb}
                </span>
              )}
            </div>
            {view && (
              <p className="mt-1 text-xs text-slate-400">
                {view.shipment.failedReasonLabel} · {view.shipment.paymentMode} ·{" "}
                <span className="text-slate-300">{view.shipment.deliveryStatusLabel}</span>
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {headerAction}
            {view &&
              onRequestHumanTakeover &&
              !view.humanTakeover.active &&
              !view.optedOut &&
              !view.closed && (
                <Button
                  variant="darkSecondary"
                  size="sm"
                  disabled={sending}
                  onClick={() => void onRequestHumanTakeover()}
                >
                  <Headset className="h-3.5 w-3.5" aria-hidden="true" />
                  Talk to Agent
                </Button>
              )}
          </div>
        </div>
      </header>

      {/* Status Notice */}
      {statusBanner && (
        <div className={`border-b px-4 py-2.5 text-xs ${statusBanner.tone}`}>
          <div className="flex items-center gap-2">
            <statusBanner.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{statusBanner.text}</span>
          </div>
        </div>
      )}

      {(error || validationError) && (
        <div className="px-4 pt-3">
          <ErrorState message={(error || validationError)!} dark />
        </div>
      )}

      {/* Message History */}
      <div
        className={`flex-1 overflow-y-auto bg-[#060b16]/80 px-4 py-4 space-y-3 ${
          compact ? "min-h-[260px] max-h-[340px]" : "min-h-[340px] max-h-[460px]"
        }`}
      >
        {view?.messages.map((msg) => {
          const isCustomer = msg.sender === "CUSTOMER";
          const isSystem = msg.sender === "SYSTEM";
          if (isSystem) {
            return (
              <div key={msg.id} className="flex justify-center">
                <span className="rounded-full border border-slate-800 bg-slate-900 px-3 py-1 text-[11px] text-slate-400">
                  {msg.text}
                </span>
              </div>
            );
          }
          return (
            <div
              key={msg.id}
              className={`flex ${isCustomer ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[84%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                  isCustomer
                    ? "bg-blue-600 text-white rounded-tr-xs"
                    : "border border-slate-800 bg-[#111b33] text-slate-100 rounded-tl-xs"
                }`}
              >
                <p className="mb-1 text-[10px] font-medium opacity-75">
                  {msg.sender === "CUSTOMER"
                    ? "You"
                    : msg.sender === "HUMAN_AGENT"
                      ? "Delivery Specialist"
                      : "ReRoutePilot Assistant"}
                </p>
                <p className="whitespace-pre-wrap">{msg.text}</p>
                <p className="mt-1 text-right text-[10px] opacity-60">
                  {new Date(msg.createdAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
              </div>
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* Deterministic Structured Scheduling & Workflow Prompts */}
      {view && view.canReply && view.structuredPrompt.kind !== "NONE" && (
        <div className="border-t border-slate-800 bg-[#0f172a] px-4 py-3.5 text-xs space-y-3">
          {view.structuredPrompt.kind === "REATTEMPT_SLOTS" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 font-semibold text-cyan-300">
                  <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                  Schedule Delivery Reattempt (Today – 3 Days, Excluding Sundays)
                </p>
                <span className="text-[11px] text-slate-400">
                  Requested slot passes scheduling rules. Carrier capacity has not yet been confirmed.
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {view.structuredPrompt.availableDates.map((d) => {
                  const sundayDisabled = isSundayIso(d.isoDate);
                  return (
                    <button
                      key={d.isoDate}
                      type="button"
                      disabled={sundayDisabled || sending}
                      title={sundayDisabled ? "Sundays are excluded from delivery scheduling" : undefined}
                      onClick={() => {
                        setValidationError(null);
                        setSelectedDateIso(d.isoDate);
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                        sundayDisabled
                          ? "cursor-not-allowed border-slate-800 bg-slate-900/40 text-slate-500 line-through"
                          : selectedDateIso === d.isoDate
                            ? "border-blue-500 bg-blue-600/20 text-cyan-200"
                            : "border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500"
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {view.structuredPrompt.availableSlots.map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      setValidationError(null);
                      setSelectedSlot(slot);
                    }}
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                      selectedSlot === slot
                        ? "border-blue-500 bg-blue-600/20 text-cyan-200"
                        : "border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500"
                    }`}
                  >
                    {SLOT_LABELS[slot]}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  variant="darkPrimary"
                  size="sm"
                  disabled={sending || !selectedDateIso || !selectedSlot}
                  onClick={() => {
                    if (!selectedDateIso || !selectedSlot || isSundayIso(selectedDateIso)) {
                      setValidationError("Please choose a valid non-Sunday date and delivery slot.");
                      return;
                    }
                    void onSendMessage(
                      `Please schedule delivery on ${selectedDateIso} in the ${selectedSlot.toLowerCase()} slot.`
                    );
                  }}
                >
                  {sending ? "Submitting..." : "Submit Date & Slot"}
                </Button>
                {view.structuredPrompt.awaitingConfirmation && (
                  <Button
                    variant="darkSecondary"
                    size="sm"
                    disabled={sending}
                    onClick={() =>
                      void onSendMessage("Yes, please confirm this delivery schedule.")
                    }
                  >
                    Confirm Reattempt
                  </Button>
                )}
              </div>
            </div>
          )}

          {view.structuredPrompt.kind === "ADDRESS_FORM" && (
            <div className="space-y-2">
              <p className="font-semibold text-cyan-300">Update delivery address</p>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="House / Street"
                  value={addressLine1}
                  onChange={(e) => setAddressLine1(e.target.value)}
                  className="col-span-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
                />
                <input
                  type="text"
                  placeholder="Landmark (optional)"
                  value={addressLandmark}
                  onChange={(e) => setAddressLandmark(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
                />
                <input
                  type="text"
                  placeholder="City"
                  value={addressCity}
                  onChange={(e) => setAddressCity(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
                />
                <input
                  type="text"
                  placeholder="6-digit Pincode"
                  value={addressPincode}
                  onChange={(e) => setAddressPincode(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
                />
                <Button
                  variant="darkPrimary"
                  size="sm"
                  disabled={sending || !addressLine1.trim() || !addressPincode.trim()}
                  onClick={() =>
                    void onSendMessage(
                      `Updated address: ${addressLine1.trim()}${
                        addressLandmark.trim() ? `, near ${addressLandmark.trim()}` : ""
                      }, ${addressCity.trim()} ${addressPincode.trim()}`
                    )
                  }
                >
                  Submit Address
                </Button>
              </div>
            </div>
          )}

          {(view.structuredPrompt.kind === "PREPAID_CONFIRM" ||
            view.structuredPrompt.kind === "RTO_CONFIRM") && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-slate-200">
                {view.structuredPrompt.kind === "PREPAID_CONFIRM"
                  ? "Confirm switching this order from COD to Prepaid?"
                  : "Confirm cancelling and returning this order?"}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="darkPrimary"
                  size="sm"
                  disabled={sending}
                  onClick={() => void onSendMessage("Yes, I confirm.")}
                >
                  Confirm
                </Button>
                <Button
                  variant="darkSecondary"
                  size="sm"
                  disabled={sending}
                  onClick={() => void onSendMessage("No, let me choose another option.")}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Message Composer */}
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void submitDraft();
        }}
        className="border-t border-slate-800 bg-[#0a1122] px-4 py-3"
      >
        <div className="flex items-center gap-2">
          <input
            type="text"
            aria-label="Customer message"
            value={draft}
            onChange={(e) => {
              setValidationError(null);
              setDraft(e.target.value);
            }}
            disabled={!view?.canReply || sending}
            placeholder={
              view?.canReply
                ? "Type your reply (English, Hindi, Hinglish, or Tamil)..."
                : "Conversation is closed or handled by a specialist."
            }
            className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
          />
          <Button
            variant="darkPrimary"
            size="md"
            type="submit"
            aria-label="Send message"
            disabled={!view?.canReply || sending || !draft.trim()}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{sending ? "Sending" : "Send"}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}
