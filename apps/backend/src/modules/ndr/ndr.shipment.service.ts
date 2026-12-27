import { ShipmentStatus } from "@prisma/client";
import type { NormalizedNdrRecord, PersistedShipmentRecord } from "./ndr.types";

/**
 * Local workflow states that must NOT be overwritten by routine TMS NDR polling.
 * Only ACTIVE -> NDR_OPEN is transitioned automatically on NDR ingestion.
 */
const PROTECTED_LOCAL_STATUSES = new Set<ShipmentStatus>([
  ShipmentStatus.REATTEMPT_SCHEDULED,
  ShipmentStatus.ADDRESS_UPDATED,
  ShipmentStatus.PREPAID_SWITCHED,
  ShipmentStatus.DELIVERED,
  ShipmentStatus.RTO_INITIATED,
  ShipmentStatus.RTO_CONFIRMED,
  ShipmentStatus.OPTED_OUT,
  ShipmentStatus.HANDED_OVER,
]);

export interface ShipmentUpsertPlan {
  action: "CREATE" | "UPDATE" | "UNCHANGED";
  nextStatus: ShipmentStatus;
  addressLine1: string;
  addressLine2: string | null;
  landmark: string | null;
  city: string;
  state: string | null;
  pincode: string;
  codAmount: string | null;
  changedFields: string[];
}

export function planShipmentUpsert(
  existing: PersistedShipmentRecord | null,
  incoming: NormalizedNdrRecord
): ShipmentUpsertPlan {
  if (!existing) {
    return {
      action: "CREATE",
      nextStatus: incoming.isClosedInTms ? ShipmentStatus.ACTIVE : ShipmentStatus.NDR_OPEN,
      addressLine1: incoming.address.line1 ?? "",
      addressLine2: incoming.address.line2,
      landmark: incoming.address.landmark,
      city: incoming.address.city ?? "",
      state: incoming.address.state,
      pincode: incoming.address.pincode ?? "",
      codAmount: incoming.codAmount,
      changedFields: ["created"],
    };
  }

  const changedFields: string[] = [];

  const nextStatus =
    !incoming.isClosedInTms &&
    existing.status === ShipmentStatus.ACTIVE &&
    !PROTECTED_LOCAL_STATUSES.has(existing.status)
      ? ShipmentStatus.NDR_OPEN
      : existing.status;

  if (nextStatus !== existing.status) {
    changedFields.push("status");
  }
  if (incoming.paymentMode !== existing.paymentMode) {
    changedFields.push("paymentMode");
  }

  const nextCodAmount = incoming.codAmount ?? existing.codAmount;
  if (nextCodAmount !== existing.codAmount) {
    changedFields.push("codAmount");
  }

  // Preserve existing shipment address fields if incoming TMS data is incomplete.
  const addressLine1 = incoming.address.line1 ?? existing.addressLine1;
  const addressLine2 = incoming.address.line2 ?? existing.addressLine2;
  const landmark = incoming.address.landmark ?? existing.landmark;
  const city = incoming.address.city ?? existing.city;
  const state = incoming.address.state ?? existing.state;
  const pincode = incoming.address.pincode ?? existing.pincode;

  if (addressLine1 !== existing.addressLine1) changedFields.push("addressLine1");
  if (addressLine2 !== existing.addressLine2) changedFields.push("addressLine2");
  if (landmark !== existing.landmark) changedFields.push("landmark");
  if (city !== existing.city) changedFields.push("city");
  if (state !== existing.state) changedFields.push("state");
  if (pincode !== existing.pincode) changedFields.push("pincode");

  return {
    action: changedFields.length > 0 ? "UPDATE" : "UNCHANGED",
    nextStatus,
    addressLine1,
    addressLine2,
    landmark,
    city,
    state,
    pincode,
    codAmount: nextCodAmount,
    changedFields,
  };
}
