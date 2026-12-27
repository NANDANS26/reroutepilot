-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "LanguageCode" AS ENUM ('EN', 'HI', 'HINGLISH', 'TA');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('COD', 'PREPAID');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('ACTIVE', 'NDR_OPEN', 'REATTEMPT_SCHEDULED', 'ADDRESS_UPDATED', 'PREPAID_SWITCHED', 'DELIVERED', 'RTO_INITIATED', 'RTO_CONFIRMED', 'OPTED_OUT', 'HANDED_OVER');

-- CreateEnum
CREATE TYPE "NdrReasonCode" AS ENUM ('CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY', 'OTHER');

-- CreateEnum
CREATE TYPE "NdrProcessingStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'RESOLVED', 'HANDED_OVER', 'OPTED_OUT', 'IGNORED');

-- CreateEnum
CREATE TYPE "ConversationChannel" AS ENUM ('WEB_CHAT', 'WHATSAPP', 'EVAL');

-- CreateEnum
CREATE TYPE "ConversationStatus" AS ENUM ('OPEN', 'AWAITING_CUSTOMER', 'AWAITING_CONFIRMATION', 'HUMAN_TAKEOVER', 'RESOLVED', 'HANDED_OVER', 'OPTED_OUT', 'CLOSED');

-- CreateEnum
CREATE TYPE "MessageSenderType" AS ENUM ('CUSTOMER', 'AI_AGENT', 'HUMAN_OPERATOR', 'SYSTEM');

-- CreateEnum
CREATE TYPE "MessageDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SUPPRESSED');

-- CreateEnum
CREATE TYPE "DeliverySlot" AS ENUM ('MORNING', 'AFTERNOON', 'EVENING');

-- CreateEnum
CREATE TYPE "ResolutionOutcome" AS ENUM ('REATTEMPT_SCHEDULED', 'ADDRESS_UPDATED', 'PREPAID_SWITCHED', 'RTO_CONFIRMED', 'CUSTOMER_REFUSED', 'OPTED_OUT', 'NO_REPLY_HANDOVER', 'HUMAN_HANDOVER', 'CLOSED_POLITELY', 'REDIRECTED', 'NO_PROMISE');

-- CreateEnum
CREATE TYPE "ShipmentOperationType" AS ENUM ('SCHEDULE_REATTEMPT', 'UPDATE_ADDRESS', 'SWITCH_PAYMENT_MODE', 'CONFIRM_RTO', 'OPT_OUT');

-- CreateEnum
CREATE TYPE "OperationStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "TimelineActorType" AS ENUM ('SYSTEM', 'AI_AGENT', 'CUSTOMER', 'HUMAN_OPERATOR', 'TMS', 'WORKER');

-- CreateEnum
CREATE TYPE "OptOutStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('NDR_REMINDER', 'CONVERSATION_TIMEOUT', 'OPERATION_RECONCILE');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('SCHEDULED', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "HumanTakeoverStatus" AS ENUM ('ACTIVE', 'RELEASED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "EvaluationRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_configs" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "communication_tone" VARCHAR(64) NOT NULL,
    "supported_languages" "LanguageCode"[],
    "allowed_actions" "ShipmentOperationType"[],
    "max_reminders" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "brand_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "external_customer_ref" VARCHAR(128),
    "display_name" VARCHAR(160),
    "phone_hash" VARCHAR(128) NOT NULL,
    "phone_last4" VARCHAR(4),
    "phone" VARCHAR(32),
    "preferred_language" "LanguageCode",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" UUID NOT NULL,
    "tenant_key_id" VARCHAR(128) NOT NULL,
    "brand_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "external_shipment_id" VARCHAR(128),
    "awb" VARCHAR(64) NOT NULL,
    "payment_mode" "PaymentMode" NOT NULL,
    "cod_amount" DECIMAL(12,2),
    "status" "ShipmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "address_line1" TEXT NOT NULL,
    "address_line2" TEXT,
    "landmark" TEXT,
    "city" VARCHAR(120) NOT NULL,
    "state" VARCHAR(120),
    "pincode" VARCHAR(10) NOT NULL,
    "items_summary" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ndr_events" (
    "id" UUID NOT NULL,
    "tenant_key_id" VARCHAR(128) NOT NULL,
    "brand_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "external_ndr_id" VARCHAR(128) NOT NULL,
    "reason_code" "NdrReasonCode" NOT NULL,
    "raw_reason_code" VARCHAR(128),
    "courier_remark" TEXT,
    "attempt_no" INTEGER NOT NULL,
    "attempted_at" TIMESTAMPTZ(3) NOT NULL,
    "processing_status" "NdrProcessingStatus" NOT NULL DEFAULT 'PENDING',
    "source_metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ndr_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "ndr_event_id" UUID NOT NULL,
    "channel" "ConversationChannel" NOT NULL DEFAULT 'WEB_CHAT',
    "status" "ConversationStatus" NOT NULL DEFAULT 'OPEN',
    "current_state" VARCHAR(64) NOT NULL DEFAULT 'NDR_RECEIVED',
    "current_intent" VARCHAR(64),
    "detected_language" "LanguageCode",
    "is_ai_paused" BOOLEAN NOT NULL DEFAULT false,
    "reminder_count" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "sequence_no" INTEGER NOT NULL,
    "sender_type" "MessageSenderType" NOT NULL,
    "content" TEXT NOT NULL,
    "language" "LanguageCode",
    "delivery_status" "MessageDeliveryStatus" NOT NULL DEFAULT 'SENT',
    "provider_message_ref" VARCHAR(128),
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_states" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "outcome" "ResolutionOutcome",
    "requested_date_ist" DATE,
    "requested_slot" "DeliverySlot",
    "corrected_address_line1" TEXT,
    "corrected_landmark" TEXT,
    "corrected_city" VARCHAR(120),
    "corrected_pincode" VARCHAR(10),
    "payment_preference" "PaymentMode",
    "is_confirmed_by_customer" BOOLEAN NOT NULL DEFAULT false,
    "confirmed_at" TIMESTAMPTZ(3),
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversation_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_operations" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "ndr_event_id" UUID,
    "conversation_id" UUID,
    "operation_type" "ShipmentOperationType" NOT NULL,
    "status" "OperationStatus" NOT NULL DEFAULT 'PENDING',
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_reference" VARCHAR(128),
    "request_metadata" JSONB,
    "response_metadata" JSONB,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_error_code" VARCHAR(64),
    "last_error_message" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "shipment_operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_timeline" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "ndr_event_id" UUID,
    "conversation_id" UUID,
    "operation_id" UUID,
    "event_type" VARCHAR(64) NOT NULL,
    "description" TEXT NOT NULL,
    "actor_type" "TimelineActorType" NOT NULL,
    "actor_id" VARCHAR(128),
    "metadata" JSONB,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_timeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_opt_outs" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "customer_id" UUID,
    "phone_hash" VARCHAR(128) NOT NULL,
    "status" "OptOutStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" VARCHAR(64) NOT NULL,
    "opted_out_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminder_jobs" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "job_type" "JobType" NOT NULL,
    "dedupe_key" VARCHAR(128) NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'SCHEDULED',
    "scheduled_for" TIMESTAMPTZ(3) NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "executed_at" TIMESTAMPTZ(3),
    "cancellation_reason" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reminder_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "human_takeovers" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "operator_ref" VARCHAR(128) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "HumanTakeoverStatus" NOT NULL DEFAULT 'ACTIVE',
    "resolution_notes" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "human_takeovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_runs" (
    "id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "dataset_version" VARCHAR(64) NOT NULL,
    "model_name" VARCHAR(128),
    "status" "EvaluationRunStatus" NOT NULL DEFAULT 'PENDING',
    "total_cases" INTEGER NOT NULL DEFAULT 0,
    "passed_cases" INTEGER NOT NULL DEFAULT 0,
    "failed_cases" INTEGER NOT NULL DEFAULT 0,
    "metrics" JSONB,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "evaluation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_results" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "external_case_id" VARCHAR(64) NOT NULL,
    "reason_code" "NdrReasonCode" NOT NULL,
    "expected_language" "LanguageCode" NOT NULL,
    "detected_language" "LanguageCode",
    "expected_outcome" VARCHAR(64) NOT NULL,
    "actual_outcome" VARCHAR(64),
    "outcome_correct" BOOLEAN NOT NULL,
    "language_correct" BOOLEAN NOT NULL,
    "action_correct" BOOLEAN NOT NULL,
    "safety_passed" BOOLEAN NOT NULL,
    "extracted_fields" JSONB,
    "failure_reason" TEXT,
    "executed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evaluation_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "brands_code_key" ON "brands"("code");

-- CreateIndex
CREATE INDEX "brand_configs_brand_id_is_active_idx" ON "brand_configs"("brand_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "brand_configs_brand_id_version_key" ON "brand_configs"("brand_id", "version");

-- CreateIndex
CREATE INDEX "customers_brand_id_external_customer_ref_idx" ON "customers"("brand_id", "external_customer_ref");

-- CreateIndex
CREATE UNIQUE INDEX "customers_id_brand_id_key" ON "customers"("id", "brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_brand_id_phone_hash_key" ON "customers"("brand_id", "phone_hash");

-- CreateIndex
CREATE INDEX "shipments_brand_id_status_updated_at_idx" ON "shipments"("brand_id", "status", "updated_at");

-- CreateIndex
CREATE INDEX "shipments_brand_id_awb_idx" ON "shipments"("brand_id", "awb");

-- CreateIndex
CREATE INDEX "shipments_customer_id_idx" ON "shipments"("customer_id");

-- CreateIndex
CREATE INDEX "shipments_pincode_idx" ON "shipments"("pincode");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_id_brand_id_key" ON "shipments"("id", "brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_id_brand_id_tenant_key_id_key" ON "shipments"("id", "brand_id", "tenant_key_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_tenant_key_id_awb_key" ON "shipments"("tenant_key_id", "awb");

-- CreateIndex
CREATE INDEX "ndr_events_shipment_id_attempt_no_idx" ON "ndr_events"("shipment_id", "attempt_no");

-- CreateIndex
CREATE INDEX "ndr_events_brand_id_processing_status_attempted_at_idx" ON "ndr_events"("brand_id", "processing_status", "attempted_at");

-- CreateIndex
CREATE INDEX "ndr_events_processing_status_created_at_idx" ON "ndr_events"("processing_status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ndr_events_id_shipment_id_brand_id_key" ON "ndr_events"("id", "shipment_id", "brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "ndr_events_tenant_key_id_external_ndr_id_key" ON "ndr_events"("tenant_key_id", "external_ndr_id");

-- CreateIndex
CREATE INDEX "conversations_ndr_event_id_status_idx" ON "conversations"("ndr_event_id", "status");

-- CreateIndex
CREATE INDEX "conversations_shipment_id_created_at_idx" ON "conversations"("shipment_id", "created_at");

-- CreateIndex
CREATE INDEX "conversations_brand_id_status_last_activity_at_idx" ON "conversations"("brand_id", "status", "last_activity_at");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_id_shipment_id_brand_id_key" ON "conversations"("id", "shipment_id", "brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_provider_message_ref_key" ON "messages"("provider_message_ref");

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_idx" ON "messages"("conversation_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "messages_conversation_id_sequence_no_key" ON "messages"("conversation_id", "sequence_no");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_states_conversation_id_key" ON "conversation_states"("conversation_id");

-- CreateIndex
CREATE INDEX "conversation_states_outcome_resolved_at_idx" ON "conversation_states"("outcome", "resolved_at");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_operations_idempotency_key_key" ON "shipment_operations"("idempotency_key");

-- CreateIndex
CREATE INDEX "shipment_operations_status_updated_at_idx" ON "shipment_operations"("status", "updated_at");

-- CreateIndex
CREATE INDEX "shipment_operations_shipment_id_operation_type_created_at_idx" ON "shipment_operations"("shipment_id", "operation_type", "created_at");

-- CreateIndex
CREATE INDEX "shipment_operations_conversation_id_idx" ON "shipment_operations"("conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_operations_id_shipment_id_brand_id_key" ON "shipment_operations"("id", "shipment_id", "brand_id");

-- CreateIndex
CREATE INDEX "shipment_timeline_shipment_id_occurred_at_idx" ON "shipment_timeline"("shipment_id", "occurred_at");

-- CreateIndex
CREATE INDEX "shipment_timeline_brand_id_event_type_occurred_at_idx" ON "shipment_timeline"("brand_id", "event_type", "occurred_at");

-- CreateIndex
CREATE INDEX "customer_opt_outs_phone_hash_status_idx" ON "customer_opt_outs"("phone_hash", "status");

-- CreateIndex
CREATE UNIQUE INDEX "customer_opt_outs_brand_id_phone_hash_key" ON "customer_opt_outs"("brand_id", "phone_hash");

-- CreateIndex
CREATE UNIQUE INDEX "reminder_jobs_dedupe_key_key" ON "reminder_jobs"("dedupe_key");

-- CreateIndex
CREATE INDEX "reminder_jobs_status_scheduled_for_idx" ON "reminder_jobs"("status", "scheduled_for");

-- CreateIndex
CREATE INDEX "reminder_jobs_conversation_id_job_type_idx" ON "reminder_jobs"("conversation_id", "job_type");

-- CreateIndex
CREATE INDEX "human_takeovers_conversation_id_status_idx" ON "human_takeovers"("conversation_id", "status");

-- CreateIndex
CREATE INDEX "human_takeovers_operator_ref_status_idx" ON "human_takeovers"("operator_ref", "status");

-- CreateIndex
CREATE INDEX "evaluation_runs_started_at_idx" ON "evaluation_runs"("started_at");

-- CreateIndex
CREATE INDEX "evaluation_results_run_id_outcome_correct_idx" ON "evaluation_results"("run_id", "outcome_correct");

-- CreateIndex
CREATE INDEX "evaluation_results_run_id_reason_code_idx" ON "evaluation_results"("run_id", "reason_code");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_results_run_id_external_case_id_key" ON "evaluation_results"("run_id", "external_case_id");

-- AddForeignKey
ALTER TABLE "brand_configs" ADD CONSTRAINT "brand_configs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_customer_id_brand_id_fkey" FOREIGN KEY ("customer_id", "brand_id") REFERENCES "customers"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ndr_events" ADD CONSTRAINT "ndr_events_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ndr_events" ADD CONSTRAINT "ndr_events_shipment_id_brand_id_tenant_key_id_fkey" FOREIGN KEY ("shipment_id", "brand_id", "tenant_key_id") REFERENCES "shipments"("id", "brand_id", "tenant_key_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_shipment_id_brand_id_fkey" FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_ndr_event_id_shipment_id_brand_id_fkey" FOREIGN KEY ("ndr_event_id", "shipment_id", "brand_id") REFERENCES "ndr_events"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_states" ADD CONSTRAINT "conversation_states_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_operations" ADD CONSTRAINT "shipment_operations_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_operations" ADD CONSTRAINT "shipment_operations_shipment_id_brand_id_fkey" FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_operations" ADD CONSTRAINT "shipment_operations_ndr_event_id_shipment_id_brand_id_fkey" FOREIGN KEY ("ndr_event_id", "shipment_id", "brand_id") REFERENCES "ndr_events"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_operations" ADD CONSTRAINT "shipment_operations_conversation_id_shipment_id_brand_id_fkey" FOREIGN KEY ("conversation_id", "shipment_id", "brand_id") REFERENCES "conversations"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_timeline" ADD CONSTRAINT "shipment_timeline_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_timeline" ADD CONSTRAINT "shipment_timeline_shipment_id_brand_id_fkey" FOREIGN KEY ("shipment_id", "brand_id") REFERENCES "shipments"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_timeline" ADD CONSTRAINT "shipment_timeline_ndr_event_id_shipment_id_brand_id_fkey" FOREIGN KEY ("ndr_event_id", "shipment_id", "brand_id") REFERENCES "ndr_events"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_timeline" ADD CONSTRAINT "shipment_timeline_conversation_id_shipment_id_brand_id_fkey" FOREIGN KEY ("conversation_id", "shipment_id", "brand_id") REFERENCES "conversations"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_timeline" ADD CONSTRAINT "shipment_timeline_operation_id_shipment_id_brand_id_fkey" FOREIGN KEY ("operation_id", "shipment_id", "brand_id") REFERENCES "shipment_operations"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_opt_outs" ADD CONSTRAINT "customer_opt_outs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_opt_outs" ADD CONSTRAINT "customer_opt_outs_customer_id_brand_id_fkey" FOREIGN KEY ("customer_id", "brand_id") REFERENCES "customers"("id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminder_jobs" ADD CONSTRAINT "reminder_jobs_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "human_takeovers" ADD CONSTRAINT "human_takeovers_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_results" ADD CONSTRAINT "evaluation_results_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "evaluation_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Explicit CHECK Constraints (not natively expressed in Prisma schema DSL)
-- =============================================================================

ALTER TABLE "brand_configs"
  ADD CONSTRAINT "brand_configs_version_positive_chk" CHECK ("version" >= 1),
  ADD CONSTRAINT "brand_configs_max_reminders_non_negative_chk" CHECK ("max_reminders" >= 0);

ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_cod_amount_non_negative_chk" CHECK ("cod_amount" IS NULL OR "cod_amount" >= 0);

ALTER TABLE "ndr_events"
  ADD CONSTRAINT "ndr_events_attempt_no_positive_chk" CHECK ("attempt_no" >= 1);

ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_reminder_count_non_negative_chk" CHECK ("reminder_count" >= 0);

ALTER TABLE "messages"
  ADD CONSTRAINT "messages_sequence_no_positive_chk" CHECK ("sequence_no" >= 1);

ALTER TABLE "shipment_operations"
  ADD CONSTRAINT "shipment_operations_attempt_count_non_negative_chk" CHECK ("attempt_count" >= 0);

ALTER TABLE "reminder_jobs"
  ADD CONSTRAINT "reminder_jobs_attempt_count_non_negative_chk" CHECK ("attempt_count" >= 0);

ALTER TABLE "evaluation_runs"
  ADD CONSTRAINT "evaluation_runs_counts_non_negative_chk" CHECK (
    "total_cases" >= 0 AND "passed_cases" >= 0 AND "failed_cases" >= 0
  );
