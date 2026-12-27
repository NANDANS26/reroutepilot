import type { TmsClient, TmsTenantCredentials } from "../../tms";

export interface AddressCandidate {
  line1: string | null;
  landmark: string | null;
  city: string | null;
  pincode: string | null;
}

export interface AddressValidationResult {
  valid: boolean;
  missingFields: string[];
  errorCode?:
    | "MISSING_ADDRESS_FIELDS"
    | "INVALID_PINCODE_FORMAT"
    | "UNSERVICEABLE_PINCODE"
    | "PINCODE_CHECK_FAILED";
  reason?: string;
  normalized?: {
    line1: string;
    landmark: string;
    city: string;
    pincode: string;
  };
}

const PINCODE_REGEX = /^[1-9]\d{5}$/;

export function validateAddressFields(candidate: AddressCandidate): {
  valid: boolean;
  missingFields: string[];
  invalidPincode: boolean;
  normalized?: {
    line1: string;
    landmark: string;
    city: string;
    pincode: string;
  };
} {
  const missingFields: string[] = [];
  const line1 = candidate.line1?.trim() ?? "";
  const landmark = candidate.landmark?.trim() ?? "";
  const city = candidate.city?.trim() ?? "";
  const pincode = candidate.pincode?.trim() ?? "";

  if (line1.length < 4) missingFields.push("line1");
  if (landmark.length < 2) missingFields.push("landmark");
  if (city.length < 2) missingFields.push("city");
  if (pincode.length === 0) missingFields.push("pincode");

  const invalidPincode = pincode.length > 0 && !PINCODE_REGEX.test(pincode);

  if (missingFields.length > 0 || invalidPincode) {
    return {
      valid: false,
      missingFields,
      invalidPincode,
    };
  }

  return {
    valid: true,
    missingFields: [],
    invalidPincode: false,
    normalized: { line1, landmark, city, pincode },
  };
}

export async function validateAddressAndServiceability(params: {
  candidate: AddressCandidate;
  tmsClient: TmsClient;
  credentials: TmsTenantCredentials;
  correlationId?: string;
}): Promise<AddressValidationResult> {
  const fieldsCheck = validateAddressFields(params.candidate);

  if (fieldsCheck.missingFields.length > 0) {
    return {
      valid: false,
      missingFields: fieldsCheck.missingFields,
      errorCode: "MISSING_ADDRESS_FIELDS",
      reason: `Missing required address fields: ${fieldsCheck.missingFields.join(", ")}.`,
    };
  }

  if (fieldsCheck.invalidPincode || !fieldsCheck.normalized) {
    return {
      valid: false,
      missingFields: [],
      errorCode: "INVALID_PINCODE_FORMAT",
      reason: "Pincode must be a valid 6-digit Indian postal code.",
    };
  }

  try {
    const pincodeResp = await params.tmsClient.checkPincode(
      params.credentials,
      fieldsCheck.normalized.pincode,
      { correlationId: params.correlationId }
    );

    if (pincodeResp.serviceable !== true) {
      return {
        valid: false,
        missingFields: [],
        errorCode: "UNSERVICEABLE_PINCODE",
        reason: `Pincode ${fieldsCheck.normalized.pincode} is not serviceable.`,
      };
    }

    return {
      valid: true,
      missingFields: [],
      normalized: fieldsCheck.normalized,
    };
  } catch (error) {
    return {
      valid: false,
      missingFields: [],
      errorCode: "PINCODE_CHECK_FAILED",
      reason:
        error instanceof Error
          ? error.message
          : "Unable to verify pincode serviceability with TMS.",
    };
  }
}
