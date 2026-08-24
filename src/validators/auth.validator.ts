// ============================================
// AUTH VALIDATORS
// ============================================
import { z } from "zod";

export const registerSchema = {
  body: z.object({
    email: z.string().trim().toLowerCase().email("A valid email is required"),
    username: z
      .string()
      .trim()
      .min(3, "Username must be at least 3 characters")
      .max(30, "Username must be at most 30 characters")
      .regex(
        /^[a-zA-Z0-9_.-]+$/,
        "Username may only contain letters, numbers, and . _ -"
      ),
    password: z
      .string()
      .min(6, "Password must be at least 6 characters")
      .max(128, "Password must be at most 128 characters"),
  }),
};

export const loginSchema = {
  body: z.object({
    email: z.string().trim().toLowerCase().email("A valid email is required"),
    password: z.string().min(1, "Password is required"),
  }),
};
