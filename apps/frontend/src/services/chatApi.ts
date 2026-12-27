import type {
  CustomerChatView,
  DemoFailureMode,
  DemoJourneyView,
  DemoScenarioId,
  LanguageCode,
} from "../types/chat";
import { apiRequest } from "./api";

export function createDemoChatSession(params: {
  scenario: DemoScenarioId;
  language?: LanguageCode;
}): Promise<{ accessToken: string; view: CustomerChatView; isSandbox?: boolean }> {
  return apiRequest<{ accessToken: string; view: CustomerChatView; isSandbox?: boolean }>(
    "/api/chat/sandbox/sessions",
    {
      method: "POST",
      body: JSON.stringify(params),
    }
  );
}

export function fetchCustomerChat(
  conversationId: string,
  accessToken: string
): Promise<{ view: CustomerChatView }> {
  return apiRequest<{ view: CustomerChatView }>(
    `/api/chat/conversations/${encodeURIComponent(conversationId)}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );
}

export function sendCustomerChatMessage(params: {
  conversationId: string;
  accessToken: string;
  message: string;
  clientMessageId: string;
}): Promise<{ view: CustomerChatView; duplicateSkipped: boolean }> {
  return apiRequest<{ view: CustomerChatView; duplicateSkipped: boolean }>(
    `/api/chat/conversations/${encodeURIComponent(params.conversationId)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({
        message: params.message,
        clientMessageId: params.clientMessageId,
      }),
    }
  );
}

export function requestCustomerHumanTakeover(params: {
  conversationId: string;
  accessToken: string;
  reason?: string;
}): Promise<{ view: CustomerChatView }> {
  return apiRequest<{ view: CustomerChatView }>(
    `/api/chat/conversations/${encodeURIComponent(params.conversationId)}/human-takeover`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({ reason: params.reason }),
    }
  );
}

export function fetchDemoJourney(
  conversationId: string,
  accessToken: string
): Promise<{ journey: DemoJourneyView }> {
  return apiRequest<{ journey: DemoJourneyView }>(
    `/api/chat/sandbox/conversations/${encodeURIComponent(conversationId)}/journey`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );
}

export function setDemoFailureSimulation(params: {
  conversationId: string;
  accessToken: string;
  mode: DemoFailureMode;
}): Promise<{ failureSimulation: DemoFailureMode; isSynthetic: true }> {
  return apiRequest<{ failureSimulation: DemoFailureMode; isSynthetic: true }>(
    `/api/chat/sandbox/conversations/${encodeURIComponent(params.conversationId)}/failure-simulation`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({ mode: params.mode }),
    }
  );
}

import type {
  BanditSimulationState,
  BanditSimulationStepResult,
  SimRecoveryPrediction,
} from "../types/ops";

export function resetDemoConversation(params: {
  conversationId: string;
  accessToken: string;
}): Promise<{ reset: boolean }> {
  return apiRequest<{ reset: boolean }>(
    `/api/chat/sandbox/conversations/${encodeURIComponent(params.conversationId)}/reset`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({}),
    }
  );
}

export function predictDemoRecovery(params: {
  brand?: string;
  ndrReason: string;
  paymentMode: "COD" | "PREPAID";
  codAmount?: number;
  attemptNo?: number;
  city?: string;
  pincode?: string;
  recoveryAction?: string;
}): Promise<{ prediction: SimRecoveryPrediction | null; available?: boolean; status?: string }> {
  return apiRequest<{ prediction: SimRecoveryPrediction | null; available?: boolean; status?: string }>(
    "/api/chat/sandbox/ml/predict-recovery",
    {
      method: "POST",
      body: JSON.stringify(params),
    }
  );
}

export function fetchDemoBanditState(): Promise<{
  bandit: BanditSimulationState | null;
  available?: boolean;
  status?: string;
}> {
  return apiRequest<{
    bandit: BanditSimulationState | null;
    available?: boolean;
    status?: string;
  }>("/api/chat/sandbox/ml/bandit/state");
}

export function stepDemoBandit(params: {
  scenario: string;
  paymentMode?: "COD" | "PREPAID";
  attemptNo?: number;
  customerEngaged?: boolean;
  requestedSunday?: boolean;
  optedOut?: boolean;
  humanSupportRequested?: boolean;
  city?: string;
  seed?: number;
}): Promise<{ step: BanditSimulationStepResult }> {
  return apiRequest<{ step: BanditSimulationStepResult }>("/api/chat/sandbox/ml/bandit/step", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function batchDemoBandit(
  nSteps = 25,
  seed = 42
): Promise<{ batch: { steps_executed: number; batch_avg_reward: number; state: BanditSimulationState } }> {
  return apiRequest("/api/chat/sandbox/ml/bandit/batch", {
    method: "POST",
    body: JSON.stringify({ nSteps, seed }),
  });
}
