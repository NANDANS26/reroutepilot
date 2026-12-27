import fs from "node:fs";
import path from "node:path";
import {
  ConversationChannel,
  ConversationStatus,
  DeliverySlot,
  LanguageCode,
  NdrReasonCode,
  OperationStatus,
  PaymentMode,
  Prisma,
  ResolutionOutcome,
  ShipmentOperationType,
} from "@prisma/client";
import { describe, expect, it } from "vitest";
import { computePhoneHash, normalizePhone } from "../src/shared/phoneHash";

const migrationPath = path.resolve(
  __dirname,
  "../prisma/migrations/20261222192300_init_domain_schema/migration.sql"
);

const migrationSql = fs.readFileSync(migrationPath, "utf8");

/**
 * NOTE: These are OFFLINE artifact verification tests against migration.sql
 * and Prisma Client DMMF metadata. They do NOT execute against a live
 * PostgreSQL server and must not be treated as DB integration tests.
 */
describe("Database schema and migration artifacts (offline verification)", () => {
  it("generates all 15 expected domain tables in migration.sql", () => {
    const expectedTables = [
      "brands",
      "brand_configs",
      "customers",
      "shipments",
      "ndr_events",
      "conversations",
      "messages",
      "conversation_states",
      "shipment_operations",
      "shipment_timeline",
      "customer_opt_outs",
      "reminder_jobs",
      "human_takeovers",
      "evaluation_runs",
      "evaluation_results",
    ];

    for (const table of expectedTables) {
      expect(migrationSql).toContain(`CREATE TABLE "${table}"`);
    }
  });

  it("contains no destructive SQL statements", () => {
    expect(migrationSql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(migrationSql).not.toMatch(/\bDROP\s+DATABASE\b/i);
    expect(migrationSql).not.toMatch(/\bTRUNCATE\b/i);
    expect(migrationSql).not.toMatch(/\bDELETE\s+FROM\b/i);
  });

  it("enforces required unique constraints for tenant scoping, idempotency, and dedupe", () => {
    const expectedUniqueIndexes = [
      'CREATE UNIQUE INDEX "brands_code_key" ON "brands"("code")',
      'CREATE UNIQUE INDEX "brand_configs_brand_id_version_key" ON "brand_configs"("brand_id", "version")',
      'CREATE UNIQUE INDEX "customers_id_brand_id_key" ON "customers"("id", "brand_id")',
      'CREATE UNIQUE INDEX "customers_brand_id_phone_hash_key" ON "customers"("brand_id", "phone_hash")',
      'CREATE UNIQUE INDEX "shipments_id_brand_id_key" ON "shipments"("id", "brand_id")',
      'CREATE UNIQUE INDEX "shipments_id_brand_id_tenant_key_id_key" ON "shipments"("id", "brand_id", "tenant_key_id")',
      'CREATE UNIQUE INDEX "shipments_tenant_key_id_awb_key" ON "shipments"("tenant_key_id", "awb")',
      'CREATE UNIQUE INDEX "ndr_events_id_shipment_id_brand_id_key" ON "ndr_events"("id", "shipment_id", "brand_id")',
      'CREATE UNIQUE INDEX "ndr_events_tenant_key_id_external_ndr_id_key" ON "ndr_events"("tenant_key_id", "external_ndr_id")',
      'CREATE UNIQUE INDEX "conversations_id_shipment_id_brand_id_key" ON "conversations"("id", "shipment_id", "brand_id")',
      'CREATE UNIQUE INDEX "messages_conversation_id_sequence_no_key" ON "messages"("conversation_id", "sequence_no")',
      'CREATE UNIQUE INDEX "messages_provider_message_ref_key" ON "messages"("provider_message_ref")',
      'CREATE UNIQUE INDEX "conversation_states_conversation_id_key" ON "conversation_states"("conversation_id")',
      'CREATE UNIQUE INDEX "shipment_operations_id_shipment_id_brand_id_key" ON "shipment_operations"("id", "shipment_id", "brand_id")',
      'CREATE UNIQUE INDEX "shipment_operations_idempotency_key_key" ON "shipment_operations"("idempotency_key")',
      'CREATE UNIQUE INDEX "customer_opt_outs_brand_id_phone_hash_key" ON "customer_opt_outs"("brand_id", "phone_hash")',
      'CREATE UNIQUE INDEX "reminder_jobs_dedupe_key_key" ON "reminder_jobs"("dedupe_key")',
      'CREATE UNIQUE INDEX "evaluation_results_run_id_external_case_id_key" ON "evaluation_results"("run_id", "external_case_id")',
    ];

    for (const indexSql of expectedUniqueIndexes) {
      expect(migrationSql).toContain(indexSql);
    }
  });

  it("enforces composite foreign keys to prevent cross-brand, cross-tenant, and cross-shipment links", () => {
    const expectedCompositeFks = [
      'FOREIGN KEY ("customer_id", "brand_id") REFERENCES "customers"("id", "brand_id")',
      'FOREIGN KEY ("shipment_id", "brand_id", "tenant_key_id") REFERENCES "shipments"("id", "brand_id", "tenant_key_id")',
      'FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id")',
      'FOREIGN KEY ("ndr_event_id", "shipment_id", "brand_id") REFERENCES "ndr_events"("id", "shipment_id", "brand_id")',
      'FOREIGN KEY ("conversation_id", "shipment_id", "brand_id") REFERENCES "conversations"("id", "shipment_id", "brand_id")',
      'FOREIGN KEY ("operation_id", "shipment_id", "brand_id") REFERENCES "shipment_operations"("id", "shipment_id", "brand_id")',
    ];

    for (const fkSql of expectedCompositeFks) {
      expect(migrationSql).toContain(fkSql);
    }

    // Confirm composite FKs appear on all expected child tables
    expect(migrationSql).toContain(
      'ALTER TABLE "customer_opt_outs" ADD CONSTRAINT "customer_opt_outs_customer_id_brand_id_fkey"'
    );
    expect(migrationSql).toContain(
      'ALTER TABLE "shipment_operations" ADD CONSTRAINT "shipment_operations_ndr_event_id_shipment_id_brand_id_fkey"'
    );
    expect(migrationSql).toContain(
      'ALTER TABLE "shipment_timeline" ADD CONSTRAINT "shipment_timeline_operation_id_shipment_id_brand_id_fkey"'
    );
  });

  it("uses ON DELETE RESTRICT on every foreign key (never CASCADE)", () => {
    const fkStatements = migrationSql.match(/ADD CONSTRAINT .+ FOREIGN KEY .+/g) ?? [];
    expect(fkStatements.length).toBeGreaterThanOrEqual(25);
    for (const stmt of fkStatements) {
      expect(stmt).toContain("ON DELETE RESTRICT");
    }
    expect(migrationSql).not.toContain("ON DELETE CASCADE");
  });

  it("includes explicit CHECK constraints for non-negative amounts and counters", () => {
    const expectedConstraints = [
      "brand_configs_version_positive_chk",
      "brand_configs_max_reminders_non_negative_chk",
      "shipments_cod_amount_non_negative_chk",
      "ndr_events_attempt_no_positive_chk",
      "conversations_reminder_count_non_negative_chk",
      "messages_sequence_no_positive_chk",
      "shipment_operations_attempt_count_non_negative_chk",
      "reminder_jobs_attempt_count_non_negative_chk",
      "evaluation_runs_counts_non_negative_chk",
    ];

    for (const constraintName of expectedConstraints) {
      expect(migrationSql).toContain(constraintName);
    }
  });

  it("uses TIMESTAMPTZ for timestamps and DATE for IST delivery scheduling", () => {
    expect(migrationSql).toContain("TIMESTAMPTZ(3)");
    expect(migrationSql).toContain('"requested_date_ist" DATE');
  });

  it("exports expected Prisma Client enums and DMMF model metadata", () => {
    expect(Prisma.dmmf.datamodel.models).toHaveLength(24);
    expect(Object.values(LanguageCode)).toEqual(["EN", "HI", "HINGLISH", "TA"]);
    expect(Object.values(PaymentMode)).toEqual(["COD", "PREPAID"]);
    expect(Object.values(DeliverySlot)).toEqual(["MORNING", "AFTERNOON", "EVENING"]);
    expect(Object.values(OperationStatus)).toContain("UNKNOWN");
    expect(Object.values(NdrReasonCode)).toContain("CUSTOMER_NOT_REACHABLE");
    expect(Object.values(NdrReasonCode)).toContain("ADDRESS_ISSUE");
    expect(Object.values(NdrReasonCode)).toContain("FUTURE_DELIVERY_REQUESTED");
    expect(Object.values(NdrReasonCode)).toContain("CUSTOMER_REFUSED");
    expect(Object.values(NdrReasonCode)).toContain("COD_NOT_READY");
    expect(Object.values(ConversationChannel)).toContain("EVAL");
    expect(Object.values(ConversationStatus)).toContain("HUMAN_TAKEOVER");
    expect(Object.values(ResolutionOutcome)).toContain("OPTED_OUT");
    expect(Object.values(ShipmentOperationType)).toContain("SCHEDULE_REATTEMPT");
  });
});

describe("Phone hash utility (unit tests — keyed HMAC-SHA256)", () => {
  const testSecretA = "unit-test-secret-alpha-0001";
  const testSecretB = "unit-test-secret-beta-0002";

  it("normalizes phone input to digits only", () => {
    expect(normalizePhone("+91 98765-43210")).toBe("919876543210");
  });

  it("produces deterministic HMAC-SHA256 output for the same phone and secret", () => {
    const hash1 = computePhoneHash("+91 00000-00101", testSecretA);
    const hash2 = computePhoneHash("910000000101", testSecretA);
    expect(hash1).toBe(hash2);
    expect(hash1).toMatch(/^[0-9a-f]{64}$/);
  });

  it("produces different hashes for different secrets", () => {
    const hashA = computePhoneHash("0000000101", testSecretA);
    const hashB = computePhoneHash("0000000101", testSecretB);
    expect(hashA).not.toBe(hashB);
  });

  it("rejects missing or short secrets instead of falling back to plain SHA-256", () => {
    expect(() => computePhoneHash("0000000101", "")).toThrow(/PHONE_HASH_SECRET/);
    expect(() => computePhoneHash("0000000101", "too-short")).toThrow(/PHONE_HASH_SECRET/);
  });

  it("rejects inputs with no digits", () => {
    expect(() => computePhoneHash("abc-def", testSecretA)).toThrow(/at least one digit/);
  });
});
