-- Phase 5/7: Action execution, human override, and non-double-counted delayed reward attribution
-- Non-destructive additive migration.

ALTER TABLE "recovery_decision_logs"
  ADD COLUMN "executed_action" "RecoveryActionCode",
  ADD COLUMN "executed_at" TIMESTAMPTZ(3),
  ADD COLUMN "execution_status" VARCHAR(32),
  ADD COLUMN "human_overridden" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "override_reason" VARCHAR(160);

ALTER TABLE "recovery_reward_events"
  ADD COLUMN "outcome_event_id" UUID;

CREATE UNIQUE INDEX "recovery_reward_events_decision_id_reward_version_key"
  ON "recovery_reward_events"("decision_id", "reward_version");
