// ============================================
// CUSTOM ERROR CLASSES
// ============================================
// WHY CUSTOM ERRORS?
// Instead of throwing generic Error("something went wrong"),
// we throw specific errors like NotFoundError, UnauthorizedError.
// Our error handler middleware then knows exactly what
// HTTP status code to send back to the client.

export class AppError extends Error {
  public statusCode: number;
  public isOperational: boolean;

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true; // Distinguishes from programming bugs

    // Maintains proper stack trace in V8 (Node.js engine)
    Error.captureStackTrace(this, this.constructor);
  }
}

// 400 — Client sent bad data
export class BadRequestError extends AppError {
  constructor(message = "Bad request") {
    super(message, 400);
  }
}

// 400 — Request failed schema validation (carries field-level details)
export class ValidationError extends AppError {
  public details: { field: string; message: string }[];

  constructor(
    details: { field: string; message: string }[],
    message = "Validation failed"
  ) {
    super(message, 400);
    this.details = details;
  }
}

// 401 — Not authenticated (no token or invalid token)
export class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized") {
    super(message, 401);
  }
}

// 403 — Authenticated but not allowed to do this action
export class ForbiddenError extends AppError {
  constructor(message = "Forbidden") {
    super(message, 403);
  }
}

// 404 — Resource doesn't exist
export class NotFoundError extends AppError {
  constructor(message = "Not found") {
    super(message, 404);
  }
}

// 409 — Conflict (e.g., email already exists)
export class ConflictError extends AppError {
  constructor(message = "Conflict") {
    super(message, 409);
  }
}
