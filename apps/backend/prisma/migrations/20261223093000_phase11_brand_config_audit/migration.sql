-- Phase 11: Add BrandConfigAudit table for auditable, versioned per-brand configuration changes

CREATE TABLE "brand_config_audits" (
  "id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "brand_config_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "operator_id" VARCHAR(128) NOT NULL,
  "changed_fields" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "brand_config_audits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "brand_config_audits_brand_id_fkey"
    FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "brand_config_audits_brand_config_id_fkey"
    FOREIGN KEY ("brand_config_id") REFERENCES "brand_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "brand_config_audits_brand_id_created_at_idx"
  ON "brand_config_audits"("brand_id", "created_at");
