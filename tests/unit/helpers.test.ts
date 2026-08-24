// ============================================
// UNIT: helper utilities (response envelope + async wrapper)
// ============================================
import type { Request, Response, NextFunction } from "express";
import { catchAsync, sendSuccess, sendError } from "../../src/utils/helpers";

function mockRes() {
  const res = {} as Response;
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe("sendSuccess", () => {
  it("wraps data in { success: true, data } with default 200", () => {
    const res = mockRes();
    sendSuccess(res, { id: 1 });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { id: 1 } });
  });

  it("honors a custom status code", () => {
    const res = mockRes();
    sendSuccess(res, { id: 1 }, 201);
    expect(res.status).toHaveBeenCalledWith(201);
  });
});

describe("sendError", () => {
  it("wraps a message in { success: false, error } with default 500", () => {
    const res = mockRes();
    sendError(res, "kaboom");
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: "kaboom" });
  });
});

describe("catchAsync", () => {
  const req = {} as Request;
  const res = {} as Response;

  it("forwards a rejected promise to next()", async () => {
    const boom = new Error("async boom");
    const next = jest.fn() as unknown as NextFunction;
    const handler = catchAsync(async () => {
      throw boom;
    });

    handler(req, res, next);
    // Let the rejected promise settle.
    await new Promise((r) => setImmediate(r));

    expect(next).toHaveBeenCalledWith(boom);
  });

  it("does not call next() when the handler resolves", async () => {
    const next = jest.fn() as unknown as NextFunction;
    const handler = catchAsync(async () => {
      // resolves without throwing
    });

    handler(req, res, next);
    await new Promise((r) => setImmediate(r));

    expect(next).not.toHaveBeenCalled();
  });
});
