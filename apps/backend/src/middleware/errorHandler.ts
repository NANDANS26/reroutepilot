import type { NextFunction, Response } from "express";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { sendError } from "../shared/apiResponse";
import { AppError } from "../shared/appError";
import type { RequestWithId } from "./requestLogger";

interface SyntaxErrorWithStatus extends SyntaxError {
  status?: number;
  body?: unknown;
}

export function errorHandler(
  err: unknown,
  req: RequestWithId,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    logger.warn(
      {
        requestId: req.requestId,
        code: err.code,
        statusCode: err.statusCode,
        message: err.message,
      },
      "operational_error"
    );
    sendError(res, err.statusCode, err.code, err.message, req.requestId);
    return;
  }

  const maybeSyntaxError = err as SyntaxErrorWithStatus;
  if (maybeSyntaxError instanceof SyntaxError && maybeSyntaxError.status === 400 && "body" in maybeSyntaxError) {
    sendError(res, 400, "INVALID_JSON", "Malformed JSON request body.", req.requestId);
    return;
  }

  logger.error(
    {
      requestId: req.requestId,
      err:
        env.NODE_ENV === "production"
          ? { name: err instanceof Error ? err.name : "UnknownError" }
          : err,
    },
    "unhandled_error"
  );

  sendError(res, 500, "INTERNAL_ERROR", "An unexpected internal error occurred.", req.requestId);
}
