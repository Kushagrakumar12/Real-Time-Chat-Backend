// ============================================
// HELPER UTILITIES
// ============================================

/**
 * Wraps an async Express route handler to catch errors automatically.
 * Without this, every route would need try/catch blocks.
 *
 * BEFORE (without catchAsync):
 *   router.get("/users", async (req, res, next) => {
 *     try {
 *       const users = await prisma.user.findMany();
 *       res.json(users);
 *     } catch (err) {
 *       next(err);  // Must manually forward errors
 *     }
 *   });
 *
 * AFTER (with catchAsync):
 *   router.get("/users", catchAsync(async (req, res) => {
 *     const users = await prisma.user.findMany();
 *     res.json(users);
 *   }));
 *   // Errors are automatically caught and forwarded!
 */

import { Request, Response, NextFunction } from "express";

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

export const catchAsync = (fn: AsyncHandler) => {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
};

/**
 * Standard API response format.
 * Consistent responses make frontend development easier.
 */
export const sendSuccess = (res: Response, data: unknown, statusCode = 200) => {
  res.status(statusCode).json({
    success: true,
    data,
  });
};

export const sendError = (res: Response, message: string, statusCode = 500) => {
  res.status(statusCode).json({
    success: false,
    error: message,
  });
};
