// ============================================
// INTEGRATION: Redis-backed rate limiting
// ============================================
// The app limiters are deliberately skipped in tests (deterministic suites), so
// the Redis store path had NO coverage at all — and that is exactly where a
// production-down bug hid: the store issues SCRIPT LOAD in its constructor, at
// import time, before connectRedis() runs. That threw ClientClosedError,
// rate-limit-redis cached the rejected promise for the life of the process, and
// every /api request returned 500 forever.
//
// These tests build limiters with the real Redis store and drive them over HTTP.

import express from "express";
import request from "supertest";
import rateLimit from "express-rate-limit";

import { createRedisStore } from "../../src/middleware/rateLimiter";
import { redisClient, whenRedisReady } from "../../src/lib/redis";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A minimal app whose only job is to be rate limited. */
function limitedApp(prefix: string, limit: number) {
  const app = express();
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: true,
      legacyHeaders: false,
      // Irrelevant to what we're testing, and noisy behind supertest.
      validate: false,
      store: createRedisStore(prefix),
      message: { success: false, error: "Too many requests" },
    })
  );
  app.get("/ping", (_req, res) => {
    res.json({ success: true });
  });
  return app;
}

// These tests deliberately cycle the connection, so the client's final state is
// whatever the last test left behind. Close it if it's open — leaving it open
// keeps a socket handle alive and Jest never exits. This is order-independent
// with integration.setup.ts's own teardown: whichever runs second is a no-op.
afterAll(async () => {
  if (redisClient.isOpen) await redisClient.quit();
});

describe("Redis rate-limit store", () => {
  it("counts requests in Redis and returns 429 past the limit", async () => {
    const agent = request(limitedApp("rl:test:count:", 2));

    expect((await agent.get("/ping")).status).toBe(200);
    expect((await agent.get("/ping")).status).toBe(200);

    const blocked = await agent.get("/ping");
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ success: false, error: "Too many requests" });

    // The counter lives in Redis, not in process memory — that's what makes the
    // limit hold across instances.
    const keys = await redisClient.keys("rl:test:count:*");
    expect(keys.length).toBeGreaterThan(0);
  });

  it("still works when the store is created before Redis is connected", async () => {
    // Reproduce boot order: the store is constructed at import time, while the
    // client is still closed, and connectRedis() only runs afterwards.
    await redisClient.quit();
    expect(redisClient.isReady).toBe(false);

    const agent = request(limitedApp("rl:test:boot:", 2));

    // Give the store's SCRIPT LOAD a chance to (previously) blow up.
    await delay(50);
    await redisClient.connect();

    // Before the fix these were 500s: the store had cached a rejected promise
    // for its script SHA and could never recover.
    expect((await agent.get("/ping")).status).toBe(200);
    expect((await agent.get("/ping")).status).toBe(200);
    expect((await agent.get("/ping")).status).toBe(429);
  });
});

describe("whenRedisReady", () => {
  it("resolves immediately when the client is already ready", async () => {
    if (!redisClient.isOpen) await redisClient.connect();
    await expect(whenRedisReady()).resolves.toBeUndefined();
  });

  it("waits for the connection instead of rejecting when closed", async () => {
    await redisClient.quit();

    let settled = false;
    const ready = whenRedisReady().then(() => {
      settled = true;
    });

    await delay(50);
    expect(settled).toBe(false); // still waiting, not rejected

    await redisClient.connect();
    await ready;
    expect(settled).toBe(true);
  });

  it("rejects if the connection never becomes ready", async () => {
    await redisClient.quit();
    await expect(whenRedisReady(20)).rejects.toThrow(/did not become ready/);
    await redisClient.connect();
  });
});
