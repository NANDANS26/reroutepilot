import { DataProvenance, DeliverySlot } from "@prisma/client";
import type {
  DeliverySlotLiteral,
  MlClient,
  MlEvaluatedSlotCandidate,
  MlScheduleRecommendation,
} from "../ml";
import { getIstDateString } from "../workflow/validators/reattempt.validator";

const ALLOWED_SLOTS: DeliverySlotLiteral[] = ["MORNING", "AFTERNOON", "EVENING"];

export interface KnownSlotCapacityRecord {
  serviceDateIst: string;
  slot: DeliverySlotLiteral;
  totalCapacity?: number;
  assignedCount: number;
  isVerified: boolean;
  provenance: DataProvenance;
  sourceSystem: string;
}

export interface ScheduleFeasibilityInput {
  brandId: string;
  pincode: string;
  pincodeServiceable?: boolean;
  referenceDateIst?: string;
  preferredDateIst?: string;
  preferredSlot?: DeliverySlotLiteral;
  holidaysIst?: string[];
  knownCapacities?: KnownSlotCapacityRecord[];
  maxWindowDays?: number;
}

export interface BookingAttemptInput {
  brandId: string;
  shipmentId: string;
  pincode: string;
  serviceDateIst: string;
  slot: DeliverySlot;
  idempotencyKey: string;
  customerConfirmed: boolean;
  tmsValidated: boolean;
}

export interface BookingAttemptResult {
  status: "CONFIRMED" | "DUPLICATE" | "REJECTED";
  reason?: string;
  bookingId?: string;
}

function addIstDays(baseIso: string, days: number): string {
  const [y, m, d] = baseIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function isSundayIso(isoDate: string): boolean {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 6 ? false : new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
}

export class SchedulingService {
  private readonly bookingsByIdempotencyKey = new Map<string, BookingAttemptResult>();

  constructor(private readonly mlClient?: MlClient) {}

  async recommendSchedule(
    input: ScheduleFeasibilityInput,
    correlationId?: string
  ): Promise<MlScheduleRecommendation> {
    if (this.mlClient) {
      const remote = await this.mlClient.recommendSchedule(
        {
          brandId: input.brandId,
          pincode: input.pincode,
          pincodeServiceable: input.pincodeServiceable,
          referenceDateIst: input.referenceDateIst,
          preferredDateIst: input.preferredDateIst,
          preferredSlot: input.preferredSlot,
          holidaysIst: input.holidaysIst,
          knownCapacities: input.knownCapacities?.map((c) => ({
            service_date_ist: c.serviceDateIst,
            slot: c.slot,
            total_capacity: c.totalCapacity,
            assigned_count: c.assignedCount,
            is_verified: c.isVerified,
            provenance: c.provenance,
            source_system: c.sourceSystem,
          })),
          maxWindowDays: input.maxWindowDays,
        },
        correlationId
      );
      if (remote) {
        return remote;
      }
    }

    return this.evaluateDeterministicFallback(input);
  }

  evaluateDeterministicFallback(input: ScheduleFeasibilityInput): MlScheduleRecommendation {
    const refDate = input.referenceDateIst ?? getIstDateString();
    const maxDays = input.maxWindowDays ?? 3;
    const holidays = new Set(input.holidaysIst ?? []);
    const capMap = new Map<string, KnownSlotCapacityRecord>();
    for (const c of input.knownCapacities ?? []) {
      capMap.set(`${c.serviceDateIst}:${c.slot}`, c);
    }

    const candidates: MlEvaluatedSlotCandidate[] = [];
    for (let offset = 0; offset <= maxDays; offset++) {
      const serviceDate = addIstDays(refDate, offset);
      const sunday = isSundayIso(serviceDate);
      const holiday = holidays.has(serviceDate);

      for (const slot of ALLOWED_SLOTS) {
        const reasonCodes: string[] = [];
        let availabilityStatus: MlEvaluatedSlotCandidate["availabilityStatus"];
        let eligibleForTmsValidation = false;
        let provenance: DataProvenance = DataProvenance.OBSERVED;

        if (input.pincodeServiceable === false) {
          availabilityStatus = "CLOSED";
          reasonCodes.push("PINCODE_UNSERVICEABLE");
        } else if (sunday) {
          availabilityStatus = "SUNDAY_EXCLUDED";
          reasonCodes.push("SUNDAY_NOT_ALLOWED");
        } else if (holiday) {
          availabilityStatus = "HOLIDAY_EXCLUDED";
          reasonCodes.push("HOLIDAY_EXCLUDED");
        } else {
          const cap = capMap.get(`${serviceDate}:${slot}`);
          if (cap) {
            provenance = cap.provenance;
            if (
              cap.isVerified &&
              cap.totalCapacity !== undefined &&
              cap.assignedCount >= cap.totalCapacity
            ) {
              availabilityStatus = "FULL";
              reasonCodes.push("VERIFIED_CAPACITY_FULL");
            } else if (
              cap.isVerified &&
              cap.totalCapacity !== undefined &&
              cap.assignedCount < cap.totalCapacity
            ) {
              availabilityStatus = "AVAILABLE";
              eligibleForTmsValidation = true;
              reasonCodes.push("VERIFIED_LOCAL_CAPACITY_AVAILABLE_REQUIRES_TMS");
            } else {
              availabilityStatus = "NEEDS_TMS_VALIDATION";
              eligibleForTmsValidation = true;
              reasonCodes.push("LOCAL_CAPACITY_UNVERIFIED");
            }
          } else if (input.pincodeServiceable === true) {
            availabilityStatus = "NEEDS_TMS_VALIDATION";
            eligibleForTmsValidation = true;
            reasonCodes.push("TMS_NO_SLOT_CAPACITY_ENDPOINT");
          } else {
            availabilityStatus = "UNKNOWN";
            eligibleForTmsValidation = true;
            reasonCodes.push("CAPACITY_AND_SERVICEABILITY_UNVERIFIED");
          }
        }

        candidates.push({
          serviceDateIst: serviceDate,
          slot,
          availabilityStatus,
          eligibleForTmsValidation,
          preferenceRank: 0,
          reasonCodes,
          provenance,
        });
      }
    }

    candidates.sort((a, b) => {
      if (a.eligibleForTmsValidation !== b.eligibleForTmsValidation) {
        return a.eligibleForTmsValidation ? -1 : 1;
      }
      const aDateMatch = input.preferredDateIst && a.serviceDateIst === input.preferredDateIst ? 0 : 1;
      const bDateMatch = input.preferredDateIst && b.serviceDateIst === input.preferredDateIst ? 0 : 1;
      if (aDateMatch !== bDateMatch) return aDateMatch - bDateMatch;

      const aSlotMatch = input.preferredSlot && a.slot === input.preferredSlot ? 0 : 1;
      const bSlotMatch = input.preferredSlot && b.slot === input.preferredSlot ? 0 : 1;
      if (aSlotMatch !== bSlotMatch) return aSlotMatch - bSlotMatch;

      if (a.serviceDateIst !== b.serviceDateIst) {
        return a.serviceDateIst.localeCompare(b.serviceDateIst);
      }
      return ALLOWED_SLOTS.indexOf(a.slot) - ALLOWED_SLOTS.indexOf(b.slot);
    });

    const ranked = candidates.map((c, idx) => ({ ...c, preferenceRank: idx + 1 }));
    const recommendedCandidate = ranked.find((c) => c.eligibleForTmsValidation) ?? null;

    return {
      pincode: input.pincode,
      referenceDateIst: refDate,
      rankingMode: "DETERMINISTIC_PREFERENCE_ONLY",
      modelReadiness: "NOT_READY",
      requiresCustomerConfirmation: true,
      requiresTmsValidation: true,
      candidates: ranked,
      recommendedCandidate,
      generatedAt: new Date().toISOString(),
      note: "Deterministic feasibility and preference ordering only. Customer confirmation and TMS validation are mandatory before booking.",
    };
  }

  confirmBookingSafely(input: BookingAttemptInput): BookingAttemptResult {
    const existing = this.bookingsByIdempotencyKey.get(input.idempotencyKey);
    if (existing) {
      return { ...existing, status: "DUPLICATE" };
    }

    if (isSundayIso(input.serviceDateIst)) {
      return { status: "REJECTED", reason: "SUNDAY_NOT_ALLOWED" };
    }

    if (!input.customerConfirmed) {
      return { status: "REJECTED", reason: "CUSTOMER_CONFIRMATION_REQUIRED" };
    }

    if (!input.tmsValidated) {
      return { status: "REJECTED", reason: "TMS_VALIDATION_REQUIRED" };
    }

    const res: BookingAttemptResult = {
      status: "CONFIRMED",
      bookingId: `book_${input.idempotencyKey}`,
    };
    this.bookingsByIdempotencyKey.set(input.idempotencyKey, res);
    return res;
  }
}
