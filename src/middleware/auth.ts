// ============================================
// AUTHENTICATION MIDDLEWARE
// ============================================
// HOW JWT AUTHENTICATION WORKS:
//
// 1. User logs in → Server creates a JWT token (like a digital ID card)
// 2. Client stores the token (in localStorage or cookies)
// 3. For every request, client sends: Authorization: Bearer <token>
// 4. This middleware:
//    a. Extracts the token from the header
//    b. Verifies it hasn't been tampered with (using JWT_SECRET)
//    c. Decodes the user ID from the token
//    d. Attaches the user info to the request object
//    e. Calls next() so the route handler can access req.user
//
// If the token is missing or invalid → 401 Unauthorized

import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config";
import { prisma } from "../lib/prisma";
import { UnauthorizedError } from "../utils/errors";

// Extend Express's Request type to include our user
// This is TypeScript magic — we're telling TS that req.user exists.
// Augmenting Express's own `Express` namespace is the only way to do this, so
// the no-namespace rule doesn't apply here.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        username: string;
      };
    }
  }
}

interface JwtPayload {
  userId: string;
  iat: number;
  exp: number;
}

export const authenticate = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Step 1: Get token from Authorization header
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new UnauthorizedError("No token provided");
    }

    // "Bearer eyJhbGciOi..." → "eyJhbGciOi..."
    const token = authHeader.split(" ")[1];

    // Step 2: Verify the token (checks signature + expiration)
    const decoded = jwt.verify(token, config.jwtSecret) as unknown as JwtPayload;

    // Step 3: Find the user in the database
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, email: true, username: true },
    });

    if (!user) {
      throw new UnauthorizedError("User not found");
    }

    // Step 4: Attach user to request
    req.user = user;

    // Step 5: Continue to the next middleware/route
    next();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      next(error);
    } else {
      next(new UnauthorizedError("Invalid token"));
    }
  }
};
