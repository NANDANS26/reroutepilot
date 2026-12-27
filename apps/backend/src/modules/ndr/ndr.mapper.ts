import { createHmac } from "node:crypto";
import { computePhoneHash, normalizePhone } from "../../shared/phoneHash";
import type { TmsNdrRecord } from "../tms";
import type { NormalizedNdrRecord } from "./ndr.types";
import {
  mapLanguageCode,
  mapNdrReasonCode,
  mapPaymentMode,
  NdrValidationError,
  rawTmsNdrSchema,
} from "./ndr.validation";

function buildMissingPhoneSentinelHash(
  secret: string,
  identifier: string
): string {
  // Deterministic non-phone sentinel so phone-less customers remain isolated
  // without inventing a synthetic phone number.
  return createHmac("sha256", secret)
    .update(`missing_phone:${identifier}`)
    .digest("hex");
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeTmsNdrRecord(
  raw: TmsNdrRecord,
  options: {
    phoneHashSecret: string;
    expectedBrandCode?: string;
    statusFilter?: "open" | "closed";
  }
): NormalizedNdrRecord {
  const parsed = rawTmsNdrSchema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const fieldPath = firstIssue?.path.join(".") || "payload";
    throw new NdrValidationError(
      "INVALID_NDR_PAYLOAD",
      `Invalid NDR field '${fieldPath}': ${firstIssue?.message ?? "validation failed"}`
    );
  }

  const data = parsed.data;

  // Reject brand mismatch if tenant config specifies an expected brand.
  if (
    options.expectedBrandCode &&
    data.brand &&
    data.brand.toLowerCase() !== options.expectedBrandCode.toLowerCase()
  ) {
    throw new NdrValidationError(
      "BRAND_MISMATCH",
      `Incoming NDR brand '${data.brand}' does not match expected tenant brand '${options.expectedBrandCode}'.`
    );
  }

  const rawPhone = normalizeOptionalText(data.customer?.phone);
  const digits = rawPhone ? normalizePhone(rawPhone) : "";
  const hasPhone = digits.length >= 6;

  const externalCustomerRef =
    normalizeOptionalText(data.customer?.external_id) ??
    normalizeOptionalText(data.customer?.id);

  const phoneHash = hasPhone
    ? computePhoneHash(digits, options.phoneHashSecret)
    : buildMissingPhoneSentinelHash(
        options.phoneHashSecret,
        externalCustomerRef ? `cust:${externalCustomerRef}` : `awb:${data.awb}`
      );

  const phoneLast4 = hasPhone ? digits.slice(-4) : null;
  const paymentMode = mapPaymentMode(data.payment_mode);

  const codAmount =
    data.cod_amount !== undefined && data.cod_amount !== null
      ? data.cod_amount.toFixed(2)
      : null;

  const tmsStatus = data.status?.toLowerCase();
  const isClosedInTms =
    options.statusFilter === "closed" || tmsStatus === "closed" || tmsStatus === "resolved";

  return {
    externalNdrId: data.ndr_id,
    awb: data.awb,
    incomingBrand: normalizeOptionalText(data.brand),
    reasonCode: mapNdrReasonCode(data.reason_code),
    rawReasonCode: data.reason_code,
    courierRemark: normalizeOptionalText(data.courier_remark),
    attemptNo: data.attempt_no,
    attemptedAt: new Date(data.attempted_at),
    paymentMode,
    codAmount,
    isClosedInTms,
    customer: {
      externalCustomerRef,
      displayName: normalizeOptionalText(data.customer?.name),
      phoneHash,
      phoneLast4,
      hasPhone,
      preferredLanguage: mapLanguageCode(data.customer?.preferred_language),
    },
    address: {
      line1: normalizeOptionalText(data.address?.line1),
      line2: normalizeOptionalText(data.address?.line2),
      landmark: normalizeOptionalText(data.address?.landmark),
      city: normalizeOptionalText(data.address?.city),
      state: normalizeOptionalText(data.address?.state),
      pincode: normalizeOptionalText(data.address?.pincode),
    },
    itemsSummary: data.items && data.items.length > 0 ? data.items : null,
    safeSourceMetadata: {
      reasonCodeRaw: data.reason_code,
      attemptNo: data.attempt_no,
      tmsStatus: data.status ?? options.statusFilter ?? "open",
      hasCustomerPhone: hasPhone,
    },
  };
}
