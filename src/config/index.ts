// ============================================
// CONFIG — Centralized, validated configuration
// ============================================
// Why? Instead of reading process.env everywhere, we read it ONCE here,
// VALIDATE it with Zod, and export strongly-typed values.
//
// FAIL FAST: If a required variable is missing (or a secret is left at its
// insecure default in production), the process refuses to start. This is far
// safer than silently booting with a fallback secret and getting compromised.

import dotenv from "dotenv";
import { z } from "zod";

dotenv.config(); // Load .env file into process.env

// A value we must never allow to reach production.
const INSECURE_SECRETS = new Set([
  "fallback-secret",
  "change-me-to-a-random-string",
  "super-secret-jwt-key-change-in-production",
]);

const envSchema = z
  .object({
    // Server
    PORT: z.coerce.number().int().positive().default(3000),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

    // Database
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

    // Redis
    REDIS_URL: z.string().min(1).default("redis://localhost:6379"),

    // JWT
    JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
    JWT_EXPIRES_IN: z.string().min(1).default("7d"),

    // CORS — comma-separated list of allowed origins, or "*"
    CORS_ORIGIN: z.string().min(1).default("*"),

    // Rate limiting (general API)
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900_000), // 15 min
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(100),

    // Rate limiting (auth routes — stricter, prevents brute force)
    AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
    AUTH_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(20),

    // Security / limits
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
    MESSAGE_MAX_LENGTH: z.coerce.number().int().positive().default(4000),

    // Logging
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
  })
  .superRefine((env, ctx) => {
    // In production, secrets MUST be strong and non-default.
    if (env.NODE_ENV === "production") {
      if (INSECURE_SECRETS.has(env.JWT_SECRET) || env.JWT_SECRET.length < 32) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_SECRET"],
          message:
            "JWT_SECRET must be a strong, non-default value of at least 32 characters in production",
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Print a readable summary and exit — do NOT boot with bad config.
  const issues = parsed.error.issues
    .map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");
  // eslint-disable-next-line no-console
  console.error(`\n❌ Invalid environment configuration:\n${issues}\n`);
  process.exit(1);
}

const env = parsed.data;

export const config = {
  // Server
  port: env.PORT,
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === "production",
  isTest: env.NODE_ENV === "test",

  // Database
  databaseUrl: env.DATABASE_URL,

  // Redis
  redisUrl: env.REDIS_URL,

  // JWT
  jwtSecret: env.JWT_SECRET,
  jwtExpiresIn: env.JWT_EXPIRES_IN,

  // CORS — "*" means allow all; otherwise an array of exact origins
  corsOrigin:
    env.CORS_ORIGIN === "*"
      ? "*"
      : env.CORS_ORIGIN.split(",")
          .map((o) => o.trim())
          .filter(Boolean),

  // Rate limiting
  rateLimitWindowMs: env.RATE_LIMIT_WINDOW_MS,
  rateLimitMaxRequests: env.RATE_LIMIT_MAX_REQUESTS,
  authRateLimitWindowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
  authRateLimitMaxRequests: env.AUTH_RATE_LIMIT_MAX_REQUESTS,

  // Security / limits
  bcryptRounds: env.BCRYPT_ROUNDS,
  messageMaxLength: env.MESSAGE_MAX_LENGTH,

  // Logging
  logLevel: env.LOG_LEVEL,
} as const;

export type Config = typeof config;
