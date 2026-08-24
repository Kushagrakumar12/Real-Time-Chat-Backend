// ============================================
// ERROR HANDLER MIDDLEWARE
// ============================================
// This is the LAST middleware. When any route throws or calls next(error),
// Express skips remaining middleware and jumps straight here. Centralizing
// error handling means routes don't each need their own try/catch response.

import { Request, Response, NextFunction } from "express";
import { AppError, ValidationError } from "../utils/errors";
import { config } from "../config";
import { logger } from "../lib/logger";

export const errorHandler = (
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
) => {
  // Validation errors: 400 with field-level details.
  if (err instanceof ValidationError) {
    res.status(err.statusCode).json({
      success: false,
      error: err.message,
      details: err.details,
    });
    return;
  }

  // Our known operational errors carry their own status code.
  if (err instanceof AppError) {
    // 4xx are expected client errors — log at warn, not error.
    if (err.statusCode >= 500) {
      logger.error({ err, path: req.originalUrl }, err.message);
    } else {
      logger.warn({ path: req.originalUrl, status: err.statusCode }, err.message);
    }

    res.status(err.statusCode).json({
      success: false,
      error: err.message,
    });
    return;
  }

  // Unexpected errors — log the full error, but NEVER leak internals to clients
  // in production.
  logger.error({ err, path: req.originalUrl }, "Unhandled error");

  res.status(500).json({
    success: false,
    error: config.isProduction ? "Internal server error" : err.message,
  });
};
