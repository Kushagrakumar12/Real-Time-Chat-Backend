// ============================================
// SERVER ENTRY POINT — Starts everything
// ============================================
// Boot order matters:
//   1. Connect Redis (the Socket.IO adapter subscribes as soon as it attaches)
//   2. Connect the database
//   3. Initialize Socket.IO (now that Redis is ready)
//   4. Start listening
//
// app.ts defines the Express app (routes/middleware); server.ts owns the
// process lifecycle (start, stop, signal handling). Keeping them separate makes
// the app importable in tests without opening a port.

import http from "http";
import type { Server as SocketServer } from "socket.io";
import app from "./app";
import { config } from "./config";
import { logger } from "./lib/logger";
import { connectRedis, disconnectRedis } from "./lib/redis";
import { prisma } from "./lib/prisma";
import { initializeSocket } from "./socket";

const server = http.createServer(app);

// Assigned during start() so the shutdown handler can close it.
let io: SocketServer | undefined;
let shuttingDown = false;

async function start(): Promise<void> {
  try {
    // Step 1: Redis (must be up before the Socket.IO adapter attaches)
    await connectRedis();

    // Step 2: Database
    await prisma.$connect();
    logger.info("Database connected");

    // Step 3: Socket.IO (adapter needs Redis connected)
    io = initializeSocket(server);

    // Step 4: Listen
    server.listen(config.port, () => {
      logger.info(
        {
          port: config.port,
          env: config.nodeEnv,
          url: `http://localhost:${config.port}`,
        },
        "🚀 Real-Time Chat Server is running"
      );
    });
  } catch (error) {
    logger.fatal({ err: error }, "Failed to start server");
    process.exit(1);
  }
}

/**
 * Graceful shutdown — stop taking new work, drain, then release resources.
 */
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down gracefully...");

  // Hard cap: if cleanup hangs, force-exit so orchestrators don't wait forever.
  const forceExit = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    if (io) {
      await new Promise<void>((resolve) => io!.close(() => resolve()));
      logger.info("Socket.IO closed");
    }

    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    logger.info("HTTP server closed");

    await disconnectRedis();
    await prisma.$disconnect();
    logger.info("Database disconnected");

    clearTimeout(forceExit);
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "Error during shutdown");
    process.exit(1);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

// A rejected promise nobody handled, or a thrown error nobody caught, leaves the
// process in an unknown state. Log loudly and exit so the orchestrator restarts.
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection");
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception");
  void shutdown("uncaughtException");
});

void start();
