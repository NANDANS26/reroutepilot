-- Phase 08: Background Job Leases, Retry Fields & Tenant-Scoped Human Takeover Lifecycle

-- AlterTable reminder_jobs
ALTER TABLE "reminder_jobs"
  ADD COLUMN "max_attempts" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "claim_token" VARCHAR(128),
  ADD COLUMN "lease_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_error_code" VARCHAR(64),
  ADD COLUMN "provider_message_ref" VARCHAR(128);

ALTER TABLE "reminder_jobs"
  ADD CONSTRAINT "reminder_jobs_max_attempts_positive_chk" CHECK ("max_attempts" >= 1);

CREATE INDEX "reminder_jobs_status_lease_expires_at_idx" ON "reminder_jobs"("status", "lease_expires_at");

-- AlterTable human_takeovers
ALTER TABLE "human_takeovers"
  DROP CONSTRAINT "human_takeovers_conversation_id_fkey";

ALTER TABLE "human_takeovers"
  ADD COLUMN "brand_id" UUID NOT NULL,
  ADD COLUMN "shipment_id" UUID NOT NULL,
  ALTER COLUMN "operator_ref" DROP NOT NULL,
  ALTER COLUMN "status" SET DEFAULT 'REQUESTED';

CREATE INDEX "human_takeovers_brand_id_status_started_at_idx" ON "human_takeovers"("brand_id", "status", "started_at");

ALTER TABLE "human_takeovers"
  ADD CONSTRAINT "human_takeovers_brand_id_fkey"
  FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "human_takeovers"
  ADD CONSTRAINT "human_takeovers_conversation_id_shipment_id_brand_id_fkey"
  FOREIGN KEY ("conversation_id", "shipment_id", "brand_id") REFERENCES "conversations"("id", "shipment_id", "brand_id") ON DELETE RESTRICT ON UPDATE CASCADE;
