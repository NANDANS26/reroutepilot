import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

// Load root .env if present, then allow backend-local overrides without mutating existing process.env.
dotenv.config({ path: path.resolve(process.cwd(), "../../.env") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

function parseEnvBoolean(defaultValue: boolean) {
  return z.preprocess((val) => {
    if (val === undefined) return defaultValue;
    if (typeof val === "boolean") return val;
    if (typeof val === "string") {
      const trimmed = val.trim().toLowerCase();
      if (trimmed === "") return defaultValue;
      if (trimmed === "true") return true;
      if (trimmed === "false") return false;
    }
    return val;
  }, z.boolean());
}

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  FRONTEND_URL: z.url().default("http://localhost:5173"),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  PHONE_HASH_SECRET: z.string().min(16).optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().min(1).default("gemini-2.5-flash"),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(15_000),
  GEMINI_MAX_RETRIES: z.coerce.number().int().min(1).max(5).default(2),
  AI_CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.65),
  WORKER_ENABLED: parseEnvBoolean(false),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(200).max(300_000).default(5_000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  JOB_LEASE_DURATION_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
  REMINDER_DELAY_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  INTERNAL_API_TOKEN: z.string().min(16).optional(),
  CHAT_TOKEN_SECRET: z.string().min(16).optional(),
  CHAT_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(604_800).default(86_400),
  DEMO_MODE_ENABLED: parseEnvBoolean(true),
  PUBLIC_SANDBOX_ENABLED: parseEnvBoolean(true),
  PUBLIC_SANDBOX_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(120).default(15),
  EVAL_ENDPOINTS_ENABLED: parseEnvBoolean(true),
  OPS_AUTH_SECRET: z.string().min(16).optional(),
  OPS_SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(86_400).default(28_800),
  OPS_ACCESS_CODE: z.string().min(8).optional(),
  EVAL_DATASET_PATH: z.string().default("../../data/raw/sample_conversations.jsonl"),
  TMS_BASE_URL: z.url().optional(),
  TMS_API_KEY: z.string().optional(),
  TMS_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(600).default(30),
  TMS_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(10_000),
  TMS_MAX_RETRIES: z.coerce.number().int().min(1).max(10).default(3),
  ML_SERVICE_URL: z.url().optional(),
  ML_SERVICE_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(1_500),
  CARRIER_WEBHOOK_SECRET: z.string().min(16).optional(),
  CARRIER_WEBHOOK_SOURCE: z.string().min(1).default("CARRIER_WEBHOOK"),
  CARRIER_WEBHOOK_MAX_SKEW_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  OUTCOME_SYNC_ENABLED: parseEnvBoolean(false),
  OUTCOME_SYNC_INTERVAL_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(120_000),
  OUTCOME_SYNC_MAX_SHIPMENTS_PER_CYCLE: z.coerce.number().int().min(1).max(200).default(25),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:", z.flattenError(parsed.error).fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export type AppEnv = typeof env;

const UNSAFE_PLACEHOLDER_PATTERNS = [
  /^replace-with/i,
  /^dev-local-/i,
  /^changeme/i,
  /^example/i,
];

function isStrongSecret(value: string | undefined, minLength = 16): boolean {
  if (!value || value.trim().length < minLength) return false;
  return !UNSAFE_PLACEHOLDER_PATTERNS.some((p) => p.test(value.trim()));
}

/**
 * Parses explicit CORS origins from CORS_ALLOWED_ORIGINS or falls back to FRONTEND_URL.
 * Rejects wildcard `*` in production.
 */
export function resolveCorsAllowedOrigins(targetEnv: Pick<AppEnv, "NODE_ENV" | "FRONTEND_URL" | "CORS_ALLOWED_ORIGINS">): string[] {
  const raw = targetEnv.CORS_ALLOWED_ORIGINS?.trim()
    ? targetEnv.CORS_ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
    : [targetEnv.FRONTEND_URL];

  if (targetEnv.NODE_ENV === "production" && raw.some((o) => o === "*")) {
    throw new Error("Wildcard CORS origin '*' is prohibited in production.");
  }

  return raw;
}

export interface ProductionEnvDiagnostic {
  nodeEnvIsProduction: boolean;
  databaseUrlValid: boolean;
  phoneHashSecretValid: boolean;
  chatTokenSecretValid: boolean;
  internalApiTokenValid: boolean;
  demoModeDisabled: boolean;
  corsOriginsValid: boolean;
}

/**
 * Returns boolean-only validity flags for production configuration.
 * Never exposes raw values, secrets, or connection strings.
 */
export function getProductionEnvDiagnostic(targetEnv: AppEnv): ProductionEnvDiagnostic {
  let corsOriginsValid = false;
  try {
    corsOriginsValid = resolveCorsAllowedOrigins(targetEnv).length > 0;
  } catch {
    corsOriginsValid = false;
  }

  return {
    nodeEnvIsProduction: targetEnv.NODE_ENV === "production",
    databaseUrlValid: Boolean(
      targetEnv.DATABASE_URL && /^postgres(ql)?:\/\//i.test(targetEnv.DATABASE_URL)
    ),
    phoneHashSecretValid: isStrongSecret(targetEnv.PHONE_HASH_SECRET, 32),
    chatTokenSecretValid: isStrongSecret(targetEnv.CHAT_TOKEN_SECRET, 32),
    internalApiTokenValid: isStrongSecret(targetEnv.INTERNAL_API_TOKEN, 32),
    demoModeDisabled: !targetEnv.DEMO_MODE_ENABLED,
    corsOriginsValid,
  };
}

/**
 * Validates required production secrets and configuration at server startup.
 * Fails closed when NODE_ENV === "production" and unsafe or missing values are detected.
 */
export function validateProductionEnv(targetEnv: AppEnv): void {
  if (targetEnv.NODE_ENV !== "production") {
    return;
  }

  const diagnostic = getProductionEnvDiagnostic(targetEnv);
  const errors: string[] = [];

  if (!diagnostic.databaseUrlValid) {
    errors.push("DATABASE_URL must be a valid PostgreSQL connection string in production.");
  }
  if (!diagnostic.phoneHashSecretValid) {
    errors.push("PHONE_HASH_SECRET must be configured (>= 32 chars, non-placeholder) in production.");
  }
  if (!diagnostic.chatTokenSecretValid) {
    errors.push("CHAT_TOKEN_SECRET must be configured (>= 32 chars, non-placeholder) in production.");
  }
  if (!diagnostic.internalApiTokenValid) {
    errors.push("INTERNAL_API_TOKEN must be configured (>= 32 chars, non-placeholder) in production.");
  }
  if (!diagnostic.demoModeDisabled) {
    errors.push("DEMO_MODE_ENABLED must be false in production.");
  }
  if (!diagnostic.corsOriginsValid) {
    try {
      const origins = resolveCorsAllowedOrigins(targetEnv);
      if (origins.length === 0) {
        errors.push("At least one explicit CORS origin must be configured in production.");
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "Invalid production CORS configuration.");
    }
  }

  if (errors.length > 0) {
    console.error("Production environment diagnostic:", diagnostic);
    throw new Error(`Production configuration validation failed: ${errors.join(" ")}`);
  }
}
