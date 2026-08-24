// ============================================
// UNIT: validate() middleware
// ============================================
import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { validate } from "../../src/middleware/validate";
import { ValidationError } from "../../src/utils/errors";

function run(
  middleware: ReturnType<typeof validate>,
  req: Partial<Request>
): { next: jest.Mock; req: Partial<Request> } {
  const next = jest.fn();
  middleware(req as Request, {} as Response, next as unknown as NextFunction);
  return { next, req };
}

describe("validate()", () => {
  it("reassigns req.body with the parsed/transformed value on success", () => {
    const schemas = {
      body: z.object({ email: z.string().trim().toLowerCase() }),
    };
    const { next, req } = run(validate(schemas), { body: { email: "  A@B.COM " } });

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(); // no error
    expect(req.body).toEqual({ email: "a@b.com" });
  });

  it("passes a ValidationError with field details to next() on failure", () => {
    const schemas = {
      body: z.object({
        email: z.string().email("A valid email is required"),
        age: z.number(),
      }),
    };
    const { next } = run(validate(schemas), { body: { email: "nope", age: "x" } });

    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.statusCode).toBe(400);
    // One issue per invalid field, prefixed with the request part.
    const fields = err.details.map((d: { field: string }) => d.field);
    expect(fields).toContain("body.email");
    expect(fields).toContain("body.age");
  });

  it("validates params/query without reassigning them (Express 5 getters)", () => {
    const schemas = {
      params: z.object({ id: z.string().uuid() }),
    };
    const original = { id: "not-a-uuid" };
    const { next, req } = run(validate(schemas), { params: original });

    expect(next.mock.calls[0][0]).toBeInstanceOf(ValidationError);
    // params object is left untouched
    expect(req.params).toBe(original);
  });

  it("calls next() with no error when there are no schemas", () => {
    const { next } = run(validate({}), { body: { anything: true } });
    expect(next).toHaveBeenCalledWith();
  });
});
