import { DeliverySlot } from "@prisma/client";
import type { TmsDeliverySlot } from "../../tms";

export interface DateValidationResult {
  valid: boolean;
  /**
   * Validated IST calendar date in YYYY-MM-DD format (exact format expected by TMS).
   */
  dateIso?: string;
  /**
   * Midnight UTC Date representing the IST calendar date for PostgreSQL DATE storage.
   */
  dateForPg?: Date;
  dayOffset?: number;
  errorCode?:
    | "MISSING_DATE"
    | "AMBIGUOUS_DATE"
    | "PAST_DATE"
    | "OUT_OF_RANGE"
    | "SUNDAY_NOT_ALLOWED";
  reason?: string;
}

export interface SlotValidationResult {
  valid: boolean;
  slot?: DeliverySlot;
  tmsSlot?: TmsDeliverySlot;
  errorCode?: "MISSING_SLOT" | "INVALID_SLOT";
  reason?: string;
}

const IST_TIMEZONE = "Asia/Kolkata";

/**
 * Returns the YYYY-MM-DD calendar date in IST (Asia/Kolkata) for a given instant.
 */
export function getIstDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Parses a YYYY-MM-DD calendar string as a UTC-anchored date object (no local TZ shift)
 * and computes day of week (0 = Sunday .. 6 = Saturday) and epoch days.
 */
function parseCalendarDate(yyyyMmDd: string): {
  year: number;
  month: number;
  day: number;
  epochDay: number;
  dayOfWeek: number;
  pgDate: Date;
} | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);

  // Reject impossible dates like 2026-02-31
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return {
    year,
    month,
    day,
    epochDay: Math.floor(utcMs / 86_400_000),
    dayOfWeek: check.getUTCDay(),
    pgDate: check,
  };
}

function addDaysToIstDate(istToday: string, offsetDays: number): string {
  const parsed = parseCalendarDate(istToday);
  if (!parsed) {
    throw new Error(`Invalid IST date string: ${istToday}`);
  }
  const shifted = new Date((parsed.epochDay + offsetDays) * 86_400_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const WEEKDAY_NAMES: Record<string, number> = {
  sunday: 0,
  ravivar: 0,
  monday: 1,
  somvar: 1,
  tuesday: 2,
  mangalvar: 2,
  wednesday: 3,
  budhvar: 3,
  thursday: 4,
  guruvar: 4,
  friday: 5,
  shukravar: 5,
  saturday: 6,
  shanivar: 6,
};

/**
 * Resolves a customer-provided date ISO or expression into an IST YYYY-MM-DD date
 * and validates:
 * 1. Must be today (0) through +3 days ahead inclusive in IST.
 * 2. Must NOT be a Sunday.
 * 3. Rejects past dates, out-of-range dates, and ambiguous expressions.
 */
export function validateReattemptDate(params: {
  requestedDateIso?: string | null;
  requestedDateExpression?: string | null;
  now?: Date;
}): DateValidationResult {
  const now = params.now ?? new Date();
  const istTodayStr = getIstDateString(now);
  const istToday = parseCalendarDate(istTodayStr)!;

  let candidateIso: string | null = null;

  if (params.requestedDateIso && /^\d{4}-\d{2}-\d{2}$/.test(params.requestedDateIso.trim())) {
    candidateIso = params.requestedDateIso.trim();
  } else if (params.requestedDateExpression) {
    const expr = params.requestedDateExpression.trim().toLowerCase();

    if (/^\d{4}-\d{2}-\d{2}$/.test(expr)) {
      candidateIso = expr;
    } else if (
      expr === "today" ||
      expr === "aaj" ||
      expr === "आज" ||
      expr === "இன்று"
    ) {
      candidateIso = istTodayStr;
    } else if (
      expr === "tomorrow" ||
      expr === "kal" ||
      expr === "कल" ||
      expr === "நாளை"
    ) {
      candidateIso = addDaysToIstDate(istTodayStr, 1);
    } else if (
      expr === "day after tomorrow" ||
      expr === "parso" ||
      expr === "परसों" ||
      expr === "நாளை மறுநாள்"
    ) {
      candidateIso = addDaysToIstDate(istTodayStr, 2);
    } else if (expr === "yesterday" || expr === "beeta kal") {
      candidateIso = addDaysToIstDate(istTodayStr, -1);
    } else if (expr in WEEKDAY_NAMES) {
      const targetDow = WEEKDAY_NAMES[expr];
      let delta = (targetDow - istToday.dayOfWeek + 7) % 7;
      if (delta === 0 && expr !== "today") {
        // Explicit weekday matching today is treated as today (0) if valid,
        // or Sunday if Sunday (which will be rejected below).
        delta = 0;
      }
      candidateIso = addDaysToIstDate(istTodayStr, delta);
    } else {
      return {
        valid: false,
        errorCode: "AMBIGUOUS_DATE",
        reason: `Could not deterministically interpret date expression '${params.requestedDateExpression}'.`,
      };
    }
  } else {
    return {
      valid: false,
      errorCode: "MISSING_DATE",
      reason: "No delivery date provided.",
    };
  }

  const candidate = parseCalendarDate(candidateIso);
  if (!candidate) {
    return {
      valid: false,
      errorCode: "AMBIGUOUS_DATE",
      reason: `Invalid calendar date '${candidateIso}'.`,
    };
  }

  const dayOffset = candidate.epochDay - istToday.epochDay;

  if (dayOffset < 0) {
    return {
      valid: false,
      dayOffset,
      errorCode: "PAST_DATE",
      reason: `Requested date ${candidateIso} is in the past (IST today is ${istTodayStr}).`,
    };
  }

  if (dayOffset > 3) {
    return {
      valid: false,
      dayOffset,
      errorCode: "OUT_OF_RANGE",
      reason: `Requested date ${candidateIso} is ${dayOffset} days ahead; only today through +3 days ahead are permitted.`,
    };
  }

  if (candidate.dayOfWeek === 0) {
    return {
      valid: false,
      dayOffset,
      errorCode: "SUNDAY_NOT_ALLOWED",
      reason: `Requested date ${candidateIso} falls on a Sunday, when deliveries are not scheduled.`,
    };
  }

  return {
    valid: true,
    dateIso: candidateIso,
    dateForPg: candidate.pgDate,
    dayOffset,
  };
}

export function validateDeliverySlot(rawSlot: string | null | undefined): SlotValidationResult {
  if (!rawSlot) {
    return {
      valid: false,
      errorCode: "MISSING_SLOT",
      reason: "Delivery slot (morning, afternoon, or evening) is required.",
    };
  }

  const normalized = rawSlot.trim().toUpperCase();
  if (normalized === "MORNING") {
    return { valid: true, slot: DeliverySlot.MORNING, tmsSlot: "morning" };
  }
  if (normalized === "AFTERNOON") {
    return { valid: true, slot: DeliverySlot.AFTERNOON, tmsSlot: "afternoon" };
  }
  if (normalized === "EVENING") {
    return { valid: true, slot: DeliverySlot.EVENING, tmsSlot: "evening" };
  }

  return {
    valid: false,
    errorCode: "INVALID_SLOT",
    reason: `Invalid delivery slot '${rawSlot}'. Allowed slots: morning, afternoon, evening.`,
  };
}
