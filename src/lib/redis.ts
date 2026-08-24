// ============================================
// REDIS CLIENT — Connection to Redis
// ============================================
// WHAT IS REDIS?
// Redis is an in-memory data store — it keeps data in RAM
// (not on disk like PostgreSQL), making it EXTREMELY fast.
//
// We use Redis for three things:
// 1. PUB/SUB — Publish/Subscribe messaging between server instances
// 2. CACHING — Store frequently-accessed data to avoid DB queries
// 3. ONLINE USERS — Track who's currently connected
//
// WHY TWO CLIENTS?
// Redis pub/sub requires dedicated connections:
// - A "subscriber" connection can ONLY listen for messages
// - A "publisher" connection can ONLY send messages
// - A regular client is for normal operations (get/set/etc.)

import { createClient } from "redis";
import { config } from "../config";
import { logger } from "./logger";

// Type alias for the Redis client
export type RedisClientType = ReturnType<typeof createClient>;

// Regular client — for get/set/caching operations
export const redisClient = createClient({ url: config.redisUrl });

// Publisher — sends messages to channels
export const redisPublisher = createClient({ url: config.redisUrl });

// Subscriber — listens for messages on channels
export const redisSubscriber = createClient({ url: config.redisUrl });

// Error handlers (so the app doesn't crash silently)
redisClient.on("error", (err) => logger.error({ err }, "redis client error"));
redisPublisher.on("error", (err) => logger.error({ err }, "redis publisher error"));
redisSubscriber.on("error", (err) => logger.error({ err }, "redis subscriber error"));

/**
 * Resolve once the main client can actually accept commands.
 *
 * WHY THIS EXISTS: some consumers issue Redis commands at *import* time, before
 * connectRedis() has run. The rate-limit store is the one that bit us — it
 * fires SCRIPT LOAD in its constructor, which threw ClientClosedError, and
 * rate-limit-redis caches that rejected promise for the life of the process, so
 * every later /api request failed with a 500. Awaiting readiness removes the
 * import-order dependency entirely, and also covers a reconnect window.
 */
export function whenRedisReady(timeoutMs = 30_000): Promise<void> {
  if (redisClient.isReady) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      redisClient.off("ready", onReady);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Redis did not become ready within ${timeoutMs}ms`));
    }, timeoutMs);
    // A pending readiness wait must never be the reason the process stays alive
    // (e.g. a store constructed at import time while Redis is down, during a
    // shutdown that then never completes).
    timer.unref();

    redisClient.on("ready", onReady);
  });
}

/**
 * Send a raw command, waiting for the connection to be ready first.
 * Generic so callers can pin the reply type they expect (node-redis's own
 * ReplyUnion is wider than most consumers' types).
 */
export async function sendRedisCommand<T = unknown>(args: string[]): Promise<T> {
  await whenRedisReady();
  return redisClient.sendCommand<T>(args);
}

// Connect all three Redis clients
export async function connectRedis(): Promise<void> {
  await Promise.all([
    redisClient.connect(),
    redisPublisher.connect(),
    redisSubscriber.connect(),
  ]);
  logger.info("Redis connected (client + pub/sub)");
}

// Gracefully disconnect
export async function disconnectRedis(): Promise<void> {
  await Promise.all([
    redisClient.quit(),
    redisPublisher.quit(),
    redisSubscriber.quit(),
  ]);
  logger.info("Redis disconnected");
}
