import type { Response } from "express";
import { sendError } from "../shared/apiResponse";
import type { RequestWithId } from "./requestLogger";

export function notFoundHandler(req: RequestWithId, res: Response): void {
  sendError(
    res,
    404,
    "NOT_FOUND",
    `Route ${req.method} ${req.path} was not found.`,
    req.requestId
  );
}
