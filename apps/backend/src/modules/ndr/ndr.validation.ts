import { LanguageCode, NdrReasonCode, PaymentMode } from "@prisma/client";
import { z } from "zod";

const nonEmptyTrimmed = z.string().trim().min(1);

const itemSchema = z.object({
  sku: z.string().trim().min(1).default("UNKNOWN"),
  name: z.string().trim().min(1).default("Item"),
  qty: z.coerce.number().int().min(1).default(1),
});

export const rawTmsNdrSchema = z.object({
  ndr_id: nonEmptyTrimmed,
  awb: nonEmptyTrimmed,
  brand: z.string().trim().optional(),
  reason_code: nonEmptyTrimmed,
  courier_remark: z.string().trim().nullable().optional(),
  attempt_no: z.coerce.number().int().min(1),
  attempted_at: nonEmptyTrimmed.refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "attempted_at must be a valid ISO-8601 timestamp",
  }),
  payment_mode: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(["COD", "PREPAID"]))
    .default("COD"),
  cod_amount: z
    .union([z.coerce.number().finite().min(0), z.null()])
    .optional(),
  status: z.string().trim().optional(),
  customer: z
    .object({
      id: z.string().trim().optional(),
      external_id: z.string().trim().optional(),
      name: z.string().trim().nullable().optional(),
      phone: z.string().trim().nullable().optional(),
      preferred_language: z.string().trim().nullable().optional(),
    })
    .nullable()
    .optional(),
  address: z
    .object({
      line1: z.string().trim().nullable().optional(),
      line2: z.string().trim().nullable().optional(),
      landmark: z.string().trim().nullable().optional(),
      city: z.string().trim().nullable().optional(),
      state: z.string().trim().nullable().optional(),
      pincode: z.string().trim().nullable().optional(),
    })
    .nullable()
    .optional(),
  items: z.array(itemSchema).nullable().optional(),
});

export type RawTmsNdrValidated = z.infer<typeof rawTmsNdrSchema>;

const REASON_CODE_MAP: Record<string, NdrReasonCode> = {
  CUSTOMER_NOT_REACHABLE: NdrReasonCode.CUSTOMER_NOT_REACHABLE,
  ADDRESS_ISSUE: NdrReasonCode.ADDRESS_ISSUE,
  FUTURE_DELIVERY_REQUESTED: NdrReasonCode.FUTURE_DELIVERY_REQUESTED,
  CUSTOMER_REFUSED: NdrReasonCode.CUSTOMER_REFUSED,
  COD_NOT_READY: NdrReasonCode.COD_NOT_READY,
  OTHER: NdrReasonCode.OTHER,
};

export function mapNdrReasonCode(rawReasonCode: string): NdrReasonCode {
  const normalized = rawReasonCode.trim().toUpperCase();
  return REASON_CODE_MAP[normalized] ?? NdrReasonCode.OTHER;
}

export function mapLanguageCode(rawLang: string | null | undefined): LanguageCode | null {
  if (!rawLang) {
    return null;
  }
  const normalized = rawLang.trim().toLowerCase();
  switch (normalized) {
    case "en":
    case "english":
      return LanguageCode.EN;
    case "hi":
    case "hindi":
      return LanguageCode.HI;
    case "hinglish":
      return LanguageCode.HINGLISH;
    case "ta":
    case "tamil":
      return LanguageCode.TA;
    default:
      return null;
  }
}

export function mapPaymentMode(mode: "COD" | "PREPAID"): PaymentMode {
  return mode === "PREPAID" ? PaymentMode.PREPAID : PaymentMode.COD;
}

export class NdrValidationError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "NdrValidationError";
    this.code = code;
  }
}
