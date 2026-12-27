import type { Response } from "express";

export interface ResponseMeta {
  requestId?: string;
  timestamp: string;
}

export interface ApiSuccessBody<T> {
  success: true;
  data: T;
  meta: ResponseMeta;
}

export interface ApiErrorBody {
  success: false;
  error: {
    code: string;
    message: string;
  };
  meta: ResponseMeta;
}

function buildMeta(requestId?: string): ResponseMeta {
  return {
    ...(requestId ? { requestId } : {}),
    timestamp: new Date().toISOString(),
  };
}

export function sendSuccess<T>(
  res: Response,
  data: T,
  statusCode = 200,
  requestId?: string
): Response<ApiSuccessBody<T>> {
  return res.status(statusCode).json({
    success: true,
    data,
    meta: buildMeta(requestId),
  });
}

export function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  requestId?: string
): Response<ApiErrorBody> {
  return res.status(statusCode).json({
    success: false,
    error: {
      code,
      message,
    },
    meta: buildMeta(requestId),
  });
}
