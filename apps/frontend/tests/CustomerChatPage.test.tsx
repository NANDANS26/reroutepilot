import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("CustomerChatPage", () => {
  it("extracts fragment credentials, clears the URL hash, sends Bearer auth, and keeps token out of storage", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          view: {
            conversationId: "conv_chat_1",
            isDemo: false,
            language: "EN",
            actionStage: "AGENT_RESPONSE_COMPLETED",
            canReply: true,
            optedOut: false,
            closed: false,
            humanTakeover: { active: false, status: "NONE" },
            shipment: {
              awb: "AWB-CHAT-1",
              brandName: "UrbanThread",
              deliveryStatusLabel: "Rescheduling Delivery",
              failedReasonLabel: "Customer unreachable",
              paymentMode: "COD",
              itemsSummary: null,
            },
            messages: [
              {
                id: "msg_1",
                sequenceNo: 1,
                sender: "ASSISTANT",
                text: "Hello! When would you like us to reattempt AWB-CHAT-1?",
                language: "EN",
                createdAt: "2026-12-26T10:00:00.000Z",
              },
            ],
            structuredPrompt: { kind: "NONE", awaitingConfirmation: false },
            lastOperationOutcome: null,
          },
        },
      })
    );

    window.history.replaceState(null, "", "/#c=conv_chat_1&t=secret_bearer_token");
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("UrbanThread · Delivery Recovery")).toBeInTheDocument();
    });

    expect(window.location.hash).toBe("");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/chat/conversations/conv_chat_1",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer secret_bearer_token",
        }),
      })
    );
  });

  it("starts a sample chat on /chat and submits a customer message", async () => {
    const initialView = {
      conversationId: "conv_sample_1",
      isDemo: true,
      language: "EN",
      actionStage: "AGENT_RESPONSE_COMPLETED",
      canReply: true,
      optedOut: false,
      closed: false,
      humanTakeover: { active: false, status: "NONE" },
      shipment: {
        awb: "AWB-SAMPLE-1",
        brandName: "VelvetCraft",
        deliveryStatusLabel: "NDR Open",
        failedReasonLabel: "Customer unreachable",
        paymentMode: "COD",
        itemsSummary: null,
      },
      messages: [
        {
          id: "m1",
          sequenceNo: 1,
          sender: "ASSISTANT",
          text: "Hi! Please share a preferred delivery slot.",
          language: "EN",
          createdAt: "2026-12-26T10:00:00.000Z",
        },
      ],
      structuredPrompt: { kind: "NONE", awaitingConfirmation: false },
      lastOperationOutcome: null,
    };

    const replyView = {
      ...initialView,
      messages: [
        ...initialView.messages,
        {
          id: "m2",
          sequenceNo: 2,
          sender: "CUSTOMER",
          text: "Tomorrow evening works.",
          language: "EN",
          createdAt: "2026-12-26T10:01:00.000Z",
        },
      ],
    };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: { accessToken: "sample_tok", view: initialView } })
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: true, data: { view: replyView, duplicateSkipped: false } })
      );

    window.history.replaceState(null, "", "/chat");
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: /Start Sample Delivery Chat/i }));

    await waitFor(() => {
      expect(screen.getByText("VelvetCraft · Delivery Recovery")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Customer message"), {
      target: { value: "Tomorrow evening works." },
    });
    fireEvent.click(screen.getByLabelText("Send message"));

    await waitFor(() => {
      expect(screen.getByText("Tomorrow evening works.")).toBeInTheDocument();
    });
  });
});
