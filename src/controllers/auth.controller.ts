// ============================================
// AUTH CONTROLLER — Register & Login logic
// ============================================
// WHAT HAPPENS DURING REGISTRATION:
// 1. Validate input (email, username, password)
// 2. Check if email/username already exists
// 3. Hash the password (bcrypt with salt rounds)
// 4. Save user to database
// 5. Generate JWT token
// 6. Return token to client
//
// WHAT HAPPENS DURING LOGIN:
// 1. Find user by email
// 2. Compare provided password with stored hash
// 3. If match → generate JWT token
// 4. Return token
//
// IMPORTANT SECURITY CONCEPTS:
// - NEVER store plain text passwords
// - bcrypt adds "salt" (random data) to prevent rainbow table attacks
// - JWT tokens are signed, not encrypted — don't put secrets in them

import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { prisma } from "../lib/prisma";
import { config } from "../config";
import { catchAsync, sendSuccess } from "../utils/helpers";
import { BadRequestError, ConflictError, UnauthorizedError } from "../utils/errors";

/**
 * Generate a JWT token for a user.
 * The token contains the userId — nothing sensitive.
 */
function generateToken(userId: string): string {
  return jwt.sign({ userId }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  } as jwt.SignOptions);
}

// ---- REGISTER ----
export const register = catchAsync(async (req: Request, res: Response) => {
  const { email, username, password } = req.body;

  // Validation
  if (!email || !username || !password) {
    throw new BadRequestError("Email, username, and password are required");
  }

  if (password.length < 6) {
    throw new BadRequestError("Password must be at least 6 characters");
  }

  // Check if user already exists
  const existingUser = await prisma.user.findFirst({
    where: {
      OR: [{ email }, { username }],
    },
  });

  if (existingUser) {
    throw new ConflictError(
      existingUser.email === email
        ? "Email already registered"
        : "Username already taken"
    );
  }

  // Hash the password
  // Salt rounds come from config (default 12): bcrypt applies the hashing
  // algorithm 2^rounds times. More rounds = more secure but slower.
  const hashedPassword = await bcrypt.hash(password, config.bcryptRounds);

  // Create user in database
  const user = await prisma.user.create({
    data: {
      email,
      username,
      password: hashedPassword,
    },
    select: {
      id: true,
      email: true,
      username: true,
      createdAt: true,
    },
  });

  // Generate token
  const token = generateToken(user.id);

  sendSuccess(res, { user, token }, 201);
});

// ---- LOGIN ----
export const login = catchAsync(async (req: Request, res: Response) => {
  const { email, password } = req.body;

  if (!email || !password) {
    throw new BadRequestError("Email and password are required");
  }

  // Find user by email
  const user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user) {
    // Don't reveal whether email exists (security best practice)
    throw new UnauthorizedError("Invalid credentials");
  }

  // Compare passwords
  // bcrypt.compare hashes the provided password with the same salt
  // and checks if results match
  const isPasswordValid = await bcrypt.compare(password, user.password);

  if (!isPasswordValid) {
    throw new UnauthorizedError("Invalid credentials");
  }

  // Generate token
  const token = generateToken(user.id);

  sendSuccess(res, {
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
    },
    token,
  });
});

// ---- GET CURRENT USER (me) ----
export const getMe = catchAsync(async (req: Request, res: Response) => {
  // req.user is set by the authenticate middleware
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: {
      id: true,
      email: true,
      username: true,
      avatarUrl: true,
      createdAt: true,
    },
  });

  sendSuccess(res, user);
});
