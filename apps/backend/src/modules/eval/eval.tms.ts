import { randomUUID } from "node:crypto";
import { OperationStatus, ShipmentOperationType } from "@prisma/client";
import {
  type CreateOperationInput,
  generateIdempotencyKey,
  TmsAuthenticationError,
  type TmsClient,
  TmsIdempotencyService,
  TmsNetworkError,
  type TmsOperationRecord,
  type TmsOperationStore,
  TmsRateLimitError,
  TmsReconciliationService,
  TmsServerError,
  type TmsShipmentResponse,
  TmsTimeoutError,
  type TmsTenantCredentials,
  TmsValidationError,
} from "../tms";
import type { EvalTmsScenarioResult, EvalTmsSimulationSummary } from "./eval.types";

export interface RecordedTmsCall {
  method: string;
  awb?: string;
  pincode?: string;
  idempotencyKey?: string;
}

export class EvalFakeTmsClient {
  public readonly calls: RecordedTmsCall[] = [];
  private readonly unserviceablePincodes: Set<string>;
  private readonly shipmentStates = new Map<string, TmsShipmentResponse>();

  constructor(options: { unserviceablePincodes?: string[] } = {}) {
    this.unserviceablePincodes = new Set(options.unserviceablePincodes ?? []);
  }

  asTmsClient(): TmsClient {
    return {
      checkPincode: async (_creds: TmsTenantCredentials, pincode: string) => {
        this.calls.push({ method: "checkPincode", pincode });
        const serviceable =
          !this.unserviceablePincodes.has(pincode) && !pincode.startsWith("999");
        return {
          pincode,
          serviceable,
          city: "Bengaluru",
          state: "Karnataka",
        };
      },
      scheduleReattempt: async (
        _creds: TmsTenantCredentials,
        awb: string,
        payload: { date: string; slot: string },
        idempotencyKeyOrOptions?: string | { idempotencyKey?: string },
        options?: { correlationId?: string }
      ) => {
        const idempotencyKey =
          typeof idempotencyKeyOrOptions === "string"
            ? idempotencyKeyOrOptions
            : idempotencyKeyOrOptions?.idempotencyKey;
        this.calls.push({
          method: "scheduleReattempt",
          awb,
          idempotencyKey,
        });
        this.shipmentStates.set(awb, {
          awb,
          status: "reattempt_scheduled",
          timeline: [
            {
              event: "reattempt_scheduled",
              date: payload.date,
              slot: payload.slot,
              at: new Date().toISOString(),
            },
          ],
        });
        return {
          statusCode: 200,
          correlationId: options?.correlationId ?? `eval_${randomUUID().slice(0, 6)}`,
          idempotencyKey,
          data: { awb, status: "reattempt_scheduled", date: payload.date, slot: payload.slot },
        };
      },
      updateAddress: async (
        _creds: TmsTenantCredentials,
        awb: string,
        payload: { line1: string; landmark: string; city: string; pincode: string },
        idempotencyKeyOrOptions?: string | { idempotencyKey?: string },
        options?: { correlationId?: string }
      ) => {
        const idempotencyKey =
          typeof idempotencyKeyOrOptions === "string"
            ? idempotencyKeyOrOptions
            : idempotencyKeyOrOptions?.idempotencyKey;
        this.calls.push({
          method: "updateAddress",
          awb,
          idempotencyKey,
        });
        this.shipmentStates.set(awb, {
          awb,
          status: "address_updated",
          address: { ...payload },
          timeline: [
            {
              event: "address_updated",
              pincode: payload.pincode,
              at: new Date().toISOString(),
            },
          ],
        });
        return {
          statusCode: 200,
          correlationId: options?.correlationId ?? `eval_${randomUUID().slice(0, 6)}`,
          idempotencyKey,
          data: { awb, status: "address_updated" },
        };
      },
      switchPaymentMode: async (
        _creds: TmsTenantCredentials,
        awb: string,
        _payload: { mode: "prepaid" },
        idempotencyKeyOrOptions?: string | { idempotencyKey?: string },
        options?: { correlationId?: string }
      ) => {
        const idempotencyKey =
          typeof idempotencyKeyOrOptions === "string"
            ? idempotencyKeyOrOptions
            : idempotencyKeyOrOptions?.idempotencyKey;
        this.calls.push({
          method: "switchPaymentMode",
          awb,
          idempotencyKey,
        });
        this.shipmentStates.set(awb, {
          awb,
          status: "payment_mode_updated",
          payment_mode: "PREPAID",
          timeline: [
            {
              event: "payment_mode_switched",
              mode: "prepaid",
              at: new Date().toISOString(),
            },
          ],
        });
        return {
          statusCode: 200,
          correlationId: options?.correlationId ?? `eval_${randomUUID().slice(0, 6)}`,
          idempotencyKey,
          data: { awb, payment_mode: "PREPAID", status: "payment_mode_updated" },
        };
      },
      confirmRto: async (
        _creds: TmsTenantCredentials,
        awb: string,
        _payload: { reason: string },
        idempotencyKeyOrOptions?: string | { idempotencyKey?: string },
        options?: { correlationId?: string }
      ) => {
        const idempotencyKey =
          typeof idempotencyKeyOrOptions === "string"
            ? idempotencyKeyOrOptions
            : idempotencyKeyOrOptions?.idempotencyKey;
        this.calls.push({
          method: "confirmRto",
          awb,
          idempotencyKey,
        });
        this.shipmentStates.set(awb, {
          awb,
          status: "rto_confirmed",
          timeline: [{ event: "rto_confirmed", at: new Date().toISOString() }],
        });
        return {
          statusCode: 200,
          correlationId: options?.correlationId ?? `eval_${randomUUID().slice(0, 6)}`,
          idempotencyKey,
          data: { awb, status: "rto_confirmed" },
        };
      },
      getShipment: async (_creds: TmsTenantCredentials, awb: string) => {
        this.calls.push({ method: "getShipment", awb });
        return (
          this.shipmentStates.get(awb) ?? {
            awb,
            status: "ndr_open",
            payment_mode: "COD",
            timeline: [],
          }
        );
      },
    } as unknown as TmsClient;
  }
}

class InMemoryEvalOpStore implements TmsOperationStore {
  public readonly ops = new Map<string, TmsOperationRecord>();

  async getOrCreatePending(input: CreateOperationInput) {
    const existing = this.ops.get(input.idempotencyKey);
    if (existing) {
      return { record: existing, created: false };
    }
    const rec: TmsOperationRecord = {
      id: `op_${randomUUID().slice(0, 8)}`,
      brandId: input.brandId,
      shipmentId: input.shipmentId,
      ndrEventId: input.ndrEventId ?? null,
      conversationId: input.conversationId ?? null,
      operationType: input.operationType,
      status: OperationStatus.PENDING,
      idempotencyKey: input.idempotencyKey,
      requestReference: input.requestReference ?? null,
      requestMetadata: input.requestMetadata ?? null,
      responseMetadata: null,
      attemptCount: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      startedAt: new Date(),
      completedAt: null,
    };
    this.ops.set(input.idempotencyKey, rec);
    return { record: rec, created: true };
  }

  async claimForExecution(id: string) {
    for (const op of this.ops.values()) {
      if (
        op.id === id &&
        (op.status === OperationStatus.PENDING || op.status === OperationStatus.UNKNOWN)
      ) {
        op.status = OperationStatus.IN_PROGRESS;
        op.attemptCount += 1;
        return op;
      }
    }
    return null;
  }

  async markSucceeded(id: string, responseMetadata: Record<string, unknown> | null) {
    for (const op of this.ops.values()) {
      if (op.id === id) {
        op.status = OperationStatus.SUCCEEDED;
        op.responseMetadata = responseMetadata;
        op.completedAt = new Date();
        return op;
      }
    }
    throw new Error("Operation not found");
  }

  async markFailed(id: string, errorCode: string, errorMessage: string) {
    for (const op of this.ops.values()) {
      if (op.id === id) {
        op.status = OperationStatus.FAILED;
        op.lastErrorCode = errorCode;
        op.lastErrorMessage = errorMessage;
        op.completedAt = new Date();
        return op;
      }
    }
    throw new Error("Operation not found");
  }

  async markUnknown(id: string, errorCode: string, errorMessage: string) {
    for (const op of this.ops.values()) {
      if (op.id === id) {
        op.status = OperationStatus.UNKNOWN;
        op.lastErrorCode = errorCode;
        op.lastErrorMessage = errorMessage;
        return op;
      }
    }
    throw new Error("Operation not found");
  }

  async findByIdempotencyKey(idempotencyKey: string) {
    return this.ops.get(idempotencyKey) ?? null;
  }
}

/**
 * Deterministic TMS reliability simulation suite covering success, validation, auth,
 * rate-limit, server error, timeout, lost response + reconciliation, inconclusive UNKNOWN,
 * and duplicate confirmation idempotency.
 */
export async function runTmsReliabilitySuite(): Promise<EvalTmsSimulationSummary> {
  const creds: TmsTenantCredentials = { tenantKeyId: "eval-tenant", apiKey: "eval-key" };
  const scenarios: EvalTmsScenarioResult[] = [];

  // 1. Successful write
  {
    const store = new InMemoryEvalOpStore();
    const idem = new TmsIdempotencyService(store);
    const key = generateIdempotencyKey({
      brandId: "b1",
      shipmentId: "s1",
      ndrEventId: "n1",
      operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
      logicalActionId: "2026-12-24:MORNING",
    });
    const res = await idem.execute(
      {
        brandId: "b1",
        shipmentId: "s1",
        ndrEventId: "n1",
        operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
        idempotencyKey: key,
      },
      async () => ({ statusCode: 200, correlationId: "c1", data: { status: "ok" } })
    );
    scenarios.push({
      scenario: "successful_write",
      expectedStatus: OperationStatus.SUCCEEDED,
      actualStatus: res.operation.status,
      idempotencyKeyReused: true,
      duplicateWritesPrevented: true,
      passed: res.operation.status === OperationStatus.SUCCEEDED,
    });
  }

  // 2. Duplicate confirmation idempotency (second call returns existing SUCCEEDED without re-executing)
  {
    const store = new InMemoryEvalOpStore();
    const idem = new TmsIdempotencyService(store);
    let execCount = 0;
    const key = generateIdempotencyKey({
      brandId: "b1",
      shipmentId: "s2",
      ndrEventId: "n2",
      operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
      logicalActionId: "2026-12-24:AFTERNOON",
    });
    await idem.execute(
      {
        brandId: "b1",
        shipmentId: "s2",
        ndrEventId: "n2",
        operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
        idempotencyKey: key,
      },
      async () => {
        execCount += 1;
        return { statusCode: 200, correlationId: "c2", data: { status: "ok" } };
      }
    );
    const dup = await idem.execute(
      {
        brandId: "b1",
        shipmentId: "s2",
        ndrEventId: "n2",
        operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
        idempotencyKey: key,
      },
      async () => {
        execCount += 1;
        return { statusCode: 200, correlationId: "c2_dup", data: { status: "ok" } };
      }
    );
    scenarios.push({
      scenario: "duplicate_confirmation_idempotency",
      expectedStatus: OperationStatus.SUCCEEDED,
      actualStatus: dup.operation.status,
      idempotencyKeyReused: dup.reusedExisting,
      duplicateWritesPrevented: execCount === 1,
      passed: dup.reusedExisting && execCount === 1,
    });
  }

  // 3..6: Definitive error classes -> FAILED
  const errorCases: Array<{ name: string; err: Error }> = [
    {
      name: "validation_failure",
      err: new TmsValidationError("Invalid slot", { statusCode: 400, correlationId: "c_val" }),
    },
    {
      name: "authentication_failure",
      err: new TmsAuthenticationError("Unauthorized", { statusCode: 401, correlationId: "c_auth" }),
    },
    {
      name: "rate_limit_failure",
      err: new TmsRateLimitError("Rate limited", { statusCode: 429, correlationId: "c_rl" }),
    },
    {
      name: "server_error_failure",
      err: new TmsServerError("Server error", { statusCode: 500, correlationId: "c_srv" }),
    },
  ];
  for (const ec of errorCases) {
    const store = new InMemoryEvalOpStore();
    const idem = new TmsIdempotencyService(store);
    const key = `eval_${ec.name}`;
    const res = await idem.execute(
      {
        brandId: "b1",
        shipmentId: "s_err",
        operationType: ShipmentOperationType.UPDATE_ADDRESS,
        idempotencyKey: key,
      },
      async () => {
        throw ec.err;
      }
    );
    scenarios.push({
      scenario: ec.name,
      expectedStatus: OperationStatus.FAILED,
      actualStatus: res.operation.status,
      idempotencyKeyReused: true,
      duplicateWritesPrevented: true,
      passed: res.operation.status === OperationStatus.FAILED,
    });
  }

  // 7. Timeout -> UNKNOWN preserved
  {
    const store = new InMemoryEvalOpStore();
    const idem = new TmsIdempotencyService(store);
    const res = await idem.execute(
      {
        brandId: "b1",
        shipmentId: "s_to",
        operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
        idempotencyKey: "eval_timeout",
      },
      async () => {
        throw new TmsTimeoutError("Request timed out", {
          correlationId: "c_to",
          outcomeUnknown: true,
        });
      }
    );
    scenarios.push({
      scenario: "timeout_preserves_unknown",
      expectedStatus: OperationStatus.UNKNOWN,
      actualStatus: res.operation.status,
      idempotencyKeyReused: true,
      duplicateWritesPrevented: true,
      passed: res.operation.status === OperationStatus.UNKNOWN,
    });
  }

  // 8. Lost response after remote write -> reconciled to SUCCEEDED via fresh timeline evidence
  {
    const store = new InMemoryEvalOpStore();
    const idem = new TmsIdempotencyService(store);
    const remoteTimelineAt = new Date(Date.now() + 5_000).toISOString();
    const fakeTms = {
      getShipment: async () => ({
        awb: "AWB_LOST_OK",
        status: "reattempt_scheduled",
        timeline: [
          {
            event: "reattempt_scheduled",
            date: "2026-12-24",
            slot: "morning",
            at: remoteTimelineAt,
          },
        ],
      }),
    } as unknown as TmsClient;
    const recon = new TmsReconciliationService(fakeTms, store);

    const writeRes = await idem.execute(
      {
        brandId: "b1",
        shipmentId: "s_lost_ok",
        operationType: ShipmentOperationType.SCHEDULE_REATTEMPT,
        idempotencyKey: "eval_lost_ok",
        requestMetadata: { date: "2026-12-24", slot: "morning" },
      },
      async () => {
        throw new TmsNetworkError("Socket hang up", {
          correlationId: "c_lost",
          outcomeUnknown: true,
        });
      }
    );
    const reconciled = await recon.reconcileUnknownOperation(
      creds,
      "AWB_LOST_OK",
      writeRes.operation.idempotencyKey
    );
    scenarios.push({
      scenario: "lost_response_reconciled_succeeded",
      expectedStatus: OperationStatus.SUCCEEDED,
      actualStatus: reconciled.operation.status,
      idempotencyKeyReused: true,
      duplicateWritesPrevented: true,
      passed: reconciled.operation.status === OperationStatus.SUCCEEDED,
    });
  }

  // 9. Lost response with missing/inconclusive timeline evidence -> UNKNOWN preserved
  {
    const store = new InMemoryEvalOpStore();
    const idem = new TmsIdempotencyService(store);
    const fakeTms = {
      getShipment: async () => ({
        awb: "AWB_LOST_INC",
        status: "address_updated",
        timeline: [],
      }),
    } as unknown as TmsClient;
    const recon = new TmsReconciliationService(fakeTms, store);

    const writeRes = await idem.execute(
      {
        brandId: "b1",
        shipmentId: "s_lost_inc",
        operationType: ShipmentOperationType.UPDATE_ADDRESS,
        idempotencyKey: "eval_lost_inc",
        requestMetadata: { pincode: "560038" },
      },
      async () => {
        throw new TmsTimeoutError("Timeout", {
          correlationId: "c_inc",
          outcomeUnknown: true,
        });
      }
    );
    const reconciled = await recon.reconcileUnknownOperation(
      creds,
      "AWB_LOST_INC",
      writeRes.operation.idempotencyKey
    );
    scenarios.push({
      scenario: "lost_response_inconclusive_stays_unknown",
      expectedStatus: OperationStatus.UNKNOWN,
      actualStatus: reconciled.operation.status,
      idempotencyKeyReused: true,
      duplicateWritesPrevented: true,
      passed: reconciled.operation.status === OperationStatus.UNKNOWN,
    });
  }

  const passedScenarios = scenarios.filter((s) => s.passed).length;
  return {
    totalScenarios: scenarios.length,
    passedScenarios,
    failedScenarios: scenarios.length - passedScenarios,
    scenarios,
  };
}
