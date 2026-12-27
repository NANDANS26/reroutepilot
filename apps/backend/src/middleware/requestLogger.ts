import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { logger } from "../config/logger";

export interface RequestWithId extends Request {
  requestId?: string;
}

/**
 * Logs basic HTTP request metadata without headers, bodies, or query strings
 * to prevent leaking secrets or customer PII into application logs.
 */
export function requestLogger(req: RequestWithId, res: Response, next: NextFunction): void {
  const incomingId = req.header("x-request-id");
  const requestId = incomingId && incomingId.length <= 128 ? incomingId : randomUUID();
  req.requestId = requestId;
  res.setHeader("x-request-id", requestId);

  const startedAt = process.hrtime.bigint();

  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    logger.info(
      {
        requestId,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Number(durationMs.toFixed(2)),
      },
      "http_request"
    );
  });

  next();
}
