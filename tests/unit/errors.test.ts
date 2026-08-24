// ============================================
// UNIT: custom error classes
// ============================================
import {
  AppError,
  BadRequestError,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} from "../../src/utils/errors";

describe("error classes", () => {
  it("AppError carries the status code and is operational", () => {
    const err = new AppError("boom", 418);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("boom");
    expect(err.statusCode).toBe(418);
    expect(err.isOperational).toBe(true);
    expect(err.stack).toBeDefined();
  });

  it.each([
    [BadRequestError, 400, "Bad request"],
    [UnauthorizedError, 401, "Unauthorized"],
    [ForbiddenError, 403, "Forbidden"],
    [NotFoundError, 404, "Not found"],
    [ConflictError, 409, "Conflict"],
  ])(
    "%p maps to the right status with a default message",
    (Ctor, status, defaultMsg) => {
      const err = new (Ctor as new (m?: string) => AppError)();
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(status);
      expect(err.message).toBe(defaultMsg);
    }
  );

  it("subclasses accept a custom message", () => {
    expect(new NotFoundError("no channel").message).toBe("no channel");
    expect(new ConflictError("dup email").statusCode).toBe(409);
  });

  it("ValidationError is a 400 that carries field-level details", () => {
    const details = [
      { field: "body.email", message: "A valid email is required" },
      { field: "body.password", message: "Password must be at least 6 characters" },
    ];
    const err = new ValidationError(details);
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe("Validation failed");
    expect(err.details).toEqual(details);
  });
});
