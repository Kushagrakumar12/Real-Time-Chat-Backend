// ============================================
// RATE LIMITER MIDDLEWARE
// ============================================
// Rate limiting caps how many requests a client can make in a time window
// (e.g. 100 requests / 15 min per IP). It prevents abuse, brute-force attacks,
// and protects server resources.
//
// WHY A REDIS STORE?
// express-rate-limit's default store is in-memory and PER-PROCESS. The moment
// you run more than one instance (the whole point of this project), each
// instance keeps its own counters, so the effective limit multiplies by the
// number of instances. A shared Redis store gives one global counter across
// the fleet — consistent with our horizontal-scaling design.

import rateLimit, { Options } from "express-rate-limit";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import { config } from "../config";
import { sendRedisCommand } from "../lib/redis";

/**
 * Redis-backed store with a per-limiter key prefix.
 *
 * The store issues SCRIPT LOAD as soon as it is constructed — which is at import
 * time, long before connectRedis() runs in server.ts. sendRedisCommand waits for
 * the connection to be ready, so that ordering can't matter. Sending directly
 * here is what broke production: the load rejected, rate-limit-redis kept the
 * rejected promise, and every /api request 500'd for the process lifetime.
 */
export function createRedisStore(prefix: string): RedisStore {
  return new RedisStore({
    // node-redis takes the command as an array of strings.
    sendCommand: (...args: string[]) => sendRedisCommand<RedisReply>(args),
    prefix,
  });
}

// In the test environment we fall back to the in-memory store so unit tests
// don't require a running Redis instance.
function buildStore(prefix: string): Options["store"] | undefined {
  if (config.isTest) return undefined;
  return createRedisStore(prefix);
}

// General API rate limiter
export const apiLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMaxRequests,
  message: {
    success: false,
    error: "Too many requests, please try again later.",
  },
  standardHeaders: true, // Return rate limit info in `RateLimit-*` headers
  legacyHeaders: false,
  skip: () => config.isTest, // Deterministic tests
  store: buildStore("rl:api:"),
});

// Stricter limiter for authentication routes (prevent brute-force)
export const authLimiter = rateLimit({
  windowMs: config.authRateLimitWindowMs,
  max: config.authRateLimitMaxRequests,
  message: {
    success: false,
    error: "Too many authentication attempts, please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => config.isTest,
  store: buildStore("rl:auth:"),
});
