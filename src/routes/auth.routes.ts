// ============================================
// AUTH ROUTES
// ============================================
// Routes define URL paths and connect them to controller functions.
// Think of routes as a "menu" — they tell Express what to do
// when a specific URL is requested.

import { Router } from "express";
import { register, login, getMe } from "../controllers/auth.controller";
import { authenticate } from "../middleware/auth";
import { authLimiter } from "../middleware/rateLimiter";
import { validate } from "../middleware/validate";
import { registerSchema, loginSchema } from "../validators/auth.validator";

const router = Router();

// POST /api/auth/register — Create a new account
// authLimiter is applied to prevent brute-force registration
router.post("/register", authLimiter, validate(registerSchema), register);

// POST /api/auth/login — Log in and get a JWT token
router.post("/login", authLimiter, validate(loginSchema), login);

// GET /api/auth/me — Get current user's profile (requires authentication)
router.get("/me", authenticate, getMe);

export default router;
