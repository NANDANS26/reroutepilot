import pino from "pino";
import { env } from "./env";

export const logger = pino({
  level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
  base: {
    service: "dellivery-ndr-rescue-backend",
    environment: env.NODE_ENV,
  },
  redact: {
    paths: [
      "authorization",
      "req.headers.authorization",
      "*.authorization",
      "*.apiKey",
      "*.api_key",
      "*.tms_api_key",
      "*.token",
      "*.accessToken",
      "*.chatToken",
      "*.internalApiToken",
      "*.accessCode",
      "*.opsAccessCode",
      "*.opsAuthSecret",
      "*.password",
      "*.phone",
      "*.customer_phone",
      "*.address",
      "*.line1",
    ],
    censor: "[REDACTED]",
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});
