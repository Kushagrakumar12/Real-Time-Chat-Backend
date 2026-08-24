// ============================================
// EXPRESS APP — HTTP server configuration
// ============================================
// Middleware runs top-to-bottom:
//   1. pino-http    — structured request logging
//   2. helmet       — security headers
//   3. cors         — cross-origin policy (from config)
//   4. express.json — parse JSON bodies
//   5. rate limiter — on /api
//   6. routes
//   7. 404 handler
//   8. error handler (LAST)

import express from "express";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";

import { config } from "./config";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { redisClient } from "./lib/redis";
import { apiLimiter } from "./middleware/rateLimiter";
import { errorHandler } from "./middleware/errorHandler";
import { NotFoundError } from "./utils/errors";

// Import routes
import authRoutes from "./routes/auth.routes";
import workspaceRoutes from "./routes/workspace.routes";
import channelRoutes from "./routes/channel.routes";
import messageRoutes from "./routes/message.routes";

const app = express();

// Trust the first proxy hop (load balancer / ingress) so req.ip and the
// rate limiter see the real client IP from X-Forwarded-For.
app.set("trust proxy", 1);

// ============================================
// GLOBAL MIDDLEWARE
// ============================================

// Structured request logging. Health checks are noisy, so don't auto-log them.
app.use(
  pinoHttp({
    logger,
    autoLogging: {
      ignore: (req) => req.url?.startsWith("/health") ?? false,
    },
  })
);

// Security headers (clickjacking, XSS, etc.)
app.use(helmet());

// CORS — allow-list from config (or "*"). Credentials only when not wildcard.
app.use(
  cors({
    origin: config.corsOrigin,
    credentials: config.corsOrigin !== "*",
  })
);

// Parse JSON request bodies
app.use(express.json({ limit: "1mb" }));

// Rate limiter — applies to all /api routes
app.use("/api", apiLimiter);

// ============================================
// HEALTH CHECKS
// ============================================
// Liveness: is the process up? (used by orchestrators to restart crashed pods)
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// Readiness: can we actually serve traffic? (checks dependencies)
app.get("/health/ready", async (_req, res) => {
  const checks: Record<string, "ok" | "down"> = {
    database: "down",
    redis: "down",
  };

  await Promise.all([
    prisma.$queryRaw`SELECT 1`
      .then(() => {
        checks.database = "ok";
      })
      .catch(() => {}),
    redisClient
      .ping()
      .then(() => {
        checks.redis = "ok";
      })
      .catch(() => {}),
  ]);

  const healthy = Object.values(checks).every((c) => c === "ok");
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    checks,
    timestamp: new Date().toISOString(),
  });
});

// ============================================
// ROUTES
// ============================================
app.use("/api/auth", authRoutes);
app.use("/api/workspaces", workspaceRoutes);
app.use("/api/workspaces/:workspaceId/channels", channelRoutes);
app.use("/api/channels", messageRoutes);
app.use("/api/workspaces", messageRoutes);

// ============================================
// 404 HANDLER — Catches all unmatched routes
// ============================================
app.use((_req, _res, next) => {
  next(new NotFoundError("Route not found"));
});

// ============================================
// ERROR HANDLER — Must be LAST middleware
// ============================================
app.use(errorHandler);

export default app;
