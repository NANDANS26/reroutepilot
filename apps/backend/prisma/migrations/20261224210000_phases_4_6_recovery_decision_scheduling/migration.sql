-- Phases 4-6: Recovery Prediction Intelligence, Decision Intelligence, and Intelligent Scheduling
-- Non-destructive additive migration preserving all Phases 01-14 tables and constraints.

-- CreateEnum
CREATE TYPE "DataProvenance" AS ENUM ('OBSERVED', 'INFERRED', 'SIMULATED');

-- CreateEnum
CREATE TYPE "RecoveryOutcomeType" AS ENUM (
  'CUSTOMER_ENGAGED',
  'ACTION_ACCEPTED',
  'REATTEMPT_SCHEDULED',
  'DELIVERED',
  'RTO',
  'UNRESOLVED',
  'UNKNOWN'
);

-- CreateEnum
CREATE TYPE "OutcomeVerificationStatus" AS ENUM ('VERIFIED', 'UNVERIFIED', 'CONFLICTING');

-- CreateEnum
CREATE TYPE "RecoveryActionCode" AS ENUM (
  'REQUEST_ADDRESS_CONFIRMATION',
  'OFFER_REATTEMPT',
  'OFFER_DELIVERY_SLOT',
  'OFFER_REDIRECT',
  'REQUEST_PREPAID_CONFIRMATION',
  'HUMAN_REVIEW'
);

-- CreateEnum
CREATE TYPE "RewardStatus" AS ENUM ('PENDING', 'COMPUTED', 'NOT_APPLICABLE_SILENCE', 'CONFLICTING');

-- CreateEnum
CREATE TYPE "SlotAvailabilityStatus" AS ENUM (
  'AVAILABLE',
  'FULL',
  'CLOSED',
  'SUNDAY_EXCLUDED',
  'HOLIDAY_EXCLUDED',
  'NEEDS_TMS_VALIDATION',
  'UNKNOWN'
);

-- CreateTable
CREATE TABLE "recovery_outcome_events" (
  "id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "shipment_id" UUID NOT NULL,
  "ndr_event_id" UUID,
  "conversation_id" UUID,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "outcome_type" "RecoveryOutcomeType" NOT NULL,
  "verification_status" "OutcomeVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
  "provenance" "DataProvenance" NOT NULL DEFAULT 'OBSERVED',
  "source_system" VARCHAR(64) NOT NULL,
  "source_event_ref" VARCHAR(128),
  "action_attempted" "RecoveryActionCode",
  "action_timestamp" TIMESTAMPTZ(3),
  "occurred_at" TIMESTAMPTZ(3) NOT NULL,
  "is_conflicting" BOOLEAN NOT NULL DEFAULT false,
  "conflict_reason" TEXT,
  "metadata" JSONB,
  "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "recovery_outcome_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_outcome_states" (
  "id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "shipment_id" UUID NOT NULL,
  "customer_engaged" BOOLEAN NOT NULL DEFAULT false,
  "action_accepted" BOOLEAN NOT NULL DEFAULT false,
  "reattempt_scheduled" BOOLEAN NOT NULL DEFAULT false,
  "delivered_confirmed" BOOLEAN NOT NULL DEFAULT false,
  "rto_confirmed" BOOLEAN NOT NULL DEFAULT false,
  "current_outcome" "RecoveryOutcomeType" NOT NULL DEFAULT 'UNKNOWN',
  "verification_status" "OutcomeVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
  "provenance" "DataProvenance" NOT NULL DEFAULT 'OBSERVED',
  "has_conflict" BOOLEAN NOT NULL DEFAULT false,
  "last_action_attempted" "RecoveryActionCode",
  "last_action_at" TIMESTAMPTZ(3),
  "resolved_at" TIMESTAMPTZ(3),
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "recovery_outcome_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outcome_ingestion_errors" (
  "id" UUID NOT NULL,
  "brand_id" UUID,
  "source_system" VARCHAR(64) NOT NULL,
  "idempotency_key" VARCHAR(128),
  "error_code" VARCHAR(64) NOT NULL,
  "error_message" TEXT NOT NULL,
  "payload_summary" JSONB,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "outcome_ingestion_errors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_decision_logs" (
  "id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "shipment_id" UUID NOT NULL,
  "ndr_event_id" UUID,
  "conversation_id" UUID,
  "context_version" VARCHAR(32) NOT NULL,
  "context_snapshot" JSONB NOT NULL,
  "eligible_actions" JSONB NOT NULL,
  "policy_exclusions" JSONB NOT NULL,
  "authoritative_action" "RecoveryActionCode" NOT NULL,
  "shadow_recommended_action" "RecoveryActionCode",
  "shadow_action_eligible" BOOLEAN,
  "shadow_readiness_status" VARCHAR(32) NOT NULL,
  "selection_probability" DOUBLE PRECISION,
  "selection_reason" VARCHAR(128) NOT NULL,
  "model_version" VARCHAR(64) NOT NULL,
  "policy_version" VARCHAR(32) NOT NULL,
  "provenance" "DataProvenance" NOT NULL DEFAULT 'OBSERVED',
  "decided_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "recovery_decision_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_reward_events" (
  "id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "decision_id" UUID NOT NULL,
  "reward_version" VARCHAR(32) NOT NULL,
  "reward_status" "RewardStatus" NOT NULL DEFAULT 'PENDING',
  "customer_response" VARCHAR(64),
  "verified_outcome" "RecoveryOutcomeType",
  "delivery_reward" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "engagement_reward" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "acceptance_reward" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "avoided_rto_reward" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "operational_cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "policy_penalty" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "total_reward" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "provenance" "DataProvenance" NOT NULL DEFAULT 'OBSERVED',
  "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "recovery_reward_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_holidays" (
  "id" UUID NOT NULL,
  "brand_id" UUID,
  "pincode" VARCHAR(10),
  "holiday_date" DATE NOT NULL,
  "reason" VARCHAR(160) NOT NULL,
  "provenance" "DataProvenance" NOT NULL DEFAULT 'OBSERVED',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "delivery_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_slot_capacities" (
  "id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "pincode" VARCHAR(10) NOT NULL,
  "service_date_ist" DATE NOT NULL,
  "slot" "DeliverySlot" NOT NULL,
  "courier_ref" VARCHAR(64),
  "total_capacity" INTEGER,
  "assigned_count" INTEGER NOT NULL DEFAULT 0,
  "availability_status" "SlotAvailabilityStatus" NOT NULL DEFAULT 'NEEDS_TMS_VALIDATION',
  "source_system" VARCHAR(64) NOT NULL,
  "is_verified" BOOLEAN NOT NULL DEFAULT false,
  "provenance" "DataProvenance" NOT NULL DEFAULT 'OBSERVED',
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "delivery_slot_capacities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_slot_bookings" (
  "id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "shipment_id" UUID NOT NULL,
  "pincode" VARCHAR(10) NOT NULL,
  "service_date_ist" DATE NOT NULL,
  "slot" "DeliverySlot" NOT NULL,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "customer_confirmed" BOOLEAN NOT NULL DEFAULT false,
  "tms_validated" BOOLEAN NOT NULL DEFAULT false,
  "booking_status" VARCHAR(32) NOT NULL DEFAULT 'PROPOSED',
  "slot_outcome" "RecoveryOutcomeType",
  "provenance" "DataProvenance" NOT NULL DEFAULT 'OBSERVED',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "delivery_slot_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "recovery_outcome_events_idempotency_key_key" ON "recovery_outcome_events"("idempotency_key");
CREATE INDEX "recovery_outcome_events_brand_id_shipment_id_occurred_at_idx" ON "recovery_outcome_events"("brand_id", "shipment_id", "occurred_at");
CREATE INDEX "recovery_outcome_events_outcome_type_verification_status_pr_idx" ON "recovery_outcome_events"("outcome_type", "verification_status", "provenance");

CREATE UNIQUE INDEX "recovery_outcome_states_shipment_id_key" ON "recovery_outcome_states"("shipment_id");
CREATE UNIQUE INDEX "recovery_outcome_states_shipment_id_brand_id_key" ON "recovery_outcome_states"("shipment_id", "brand_id");
CREATE INDEX "recovery_outcome_states_brand_id_current_outcome_verificati_idx" ON "recovery_outcome_states"("brand_id", "current_outcome", "verification_status");

CREATE INDEX "outcome_ingestion_errors_source_system_created_at_idx" ON "outcome_ingestion_errors"("source_system", "created_at");

CREATE UNIQUE INDEX "recovery_decision_logs_id_brand_id_key" ON "recovery_decision_logs"("id", "brand_id");
CREATE INDEX "recovery_decision_logs_brand_id_decided_at_idx" ON "recovery_decision_logs"("brand_id", "decided_at");
CREATE INDEX "recovery_decision_logs_shipment_id_decided_at_idx" ON "recovery_decision_logs"("shipment_id", "decided_at");

CREATE INDEX "recovery_reward_events_brand_id_reward_status_recorded_at_idx" ON "recovery_reward_events"("brand_id", "reward_status", "recorded_at");
CREATE INDEX "recovery_reward_events_decision_id_idx" ON "recovery_reward_events"("decision_id");

CREATE INDEX "delivery_holidays_holiday_date_pincode_idx" ON "delivery_holidays"("holiday_date", "pincode");

CREATE UNIQUE INDEX "delivery_slot_capacities_brand_id_pincode_service_date_ist_s_key" ON "delivery_slot_capacities"("brand_id", "pincode", "service_date_ist", "slot");
CREATE INDEX "delivery_slot_capacities_pincode_service_date_ist_slot_idx" ON "delivery_slot_capacities"("pincode", "service_date_ist", "slot");

CREATE UNIQUE INDEX "delivery_slot_bookings_idempotency_key_key" ON "delivery_slot_bookings"("idempotency_key");
CREATE INDEX "delivery_slot_bookings_shipment_id_service_date_ist_slot_idx" ON "delivery_slot_bookings"("shipment_id", "service_date_ist", "slot");
CREATE INDEX "delivery_slot_bookings_brand_id_booking_status_idx" ON "delivery_slot_bookings"("brand_id", "booking_status");

-- AddForeignKey
ALTER TABLE "recovery_outcome_events" ADD CONSTRAINT "recovery_outcome_events_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_outcome_events" ADD CONSTRAINT "recovery_outcome_events_shipment_id_brand_id_fkey" FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_outcome_events" ADD CONSTRAINT "recovery_outcome_events_ndr_event_id_shipment_id_brand_id_fkey" FOREIGN KEY ("ndr_event_id", "shipment_id", "brand_id") REFERENCES "ndr_events"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_outcome_events" ADD CONSTRAINT "recovery_outcome_events_conversation_id_shipment_id_brand__fkey" FOREIGN KEY ("conversation_id", "shipment_id", "brand_id") REFERENCES "conversations"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "recovery_outcome_states" ADD CONSTRAINT "recovery_outcome_states_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_outcome_states" ADD CONSTRAINT "recovery_outcome_states_shipment_id_brand_id_fkey" FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "outcome_ingestion_errors" ADD CONSTRAINT "outcome_ingestion_errors_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "recovery_decision_logs" ADD CONSTRAINT "recovery_decision_logs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_decision_logs" ADD CONSTRAINT "recovery_decision_logs_shipment_id_brand_id_fkey" FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_decision_logs" ADD CONSTRAINT "recovery_decision_logs_ndr_event_id_shipment_id_brand_id_fkey" FOREIGN KEY ("ndr_event_id", "shipment_id", "brand_id") REFERENCES "ndr_events"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_decision_logs" ADD CONSTRAINT "recovery_decision_logs_conversation_id_shipment_id_brand_id_fkey" FOREIGN KEY ("conversation_id", "shipment_id", "brand_id") REFERENCES "conversations"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "recovery_reward_events" ADD CONSTRAINT "recovery_reward_events_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recovery_reward_events" ADD CONSTRAINT "recovery_reward_events_decision_id_brand_id_fkey" FOREIGN KEY ("decision_id", "brand_id") REFERENCES "recovery_decision_logs"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "delivery_holidays" ADD CONSTRAINT "delivery_holidays_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "delivery_slot_capacities" ADD CONSTRAINT "delivery_slot_capacities_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "delivery_slot_bookings" ADD CONSTRAINT "delivery_slot_bookings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_slot_bookings" ADD CONSTRAINT "delivery_slot_bookings_shipment_id_brand_id_fkey" FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;
