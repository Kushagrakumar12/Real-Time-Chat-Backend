// ============================================
// CACHE MIDDLEWARE — Redis-based response caching
// ============================================
// WHAT IS CACHING?
// Storing the result of an expensive operation so we don't
// have to redo it. Like writing down the answer to a math
// problem so you don't have to calculate it again.
//
// HOW THIS WORKS:
// 1. Request comes in (e.g., GET /api/channels/abc123/messages)
// 2. Middleware checks Redis: "Do we have a cached response for this URL?"
// 3. YES → Send cached response immediately (FAST! No DB query needed)
// 4. NO  → Let the route handler run, cache the response, then send it
//
// CACHE INVALIDATION:
// When data changes (new message sent), we DELETE the cache
// so the next request gets fresh data. This is called "invalidation."
//
// INTERVIEW TIP:
// "There are only two hard things in Computer Science:
// cache invalidation and naming things." — Phil Karlton

import { Request, Response, NextFunction } from "express";
import { redisClient } from "../lib/redis";
import { logger } from "../lib/logger";

/**
 * Creates a caching middleware with a configurable TTL (Time To Live).
 * @param ttlSeconds - How long to keep the cached data (in seconds)
 */
export const cacheMiddleware = (ttlSeconds: number = 60) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Only cache GET requests (we never cache POST/PUT/DELETE)
    if (req.method !== "GET") {
      next();
      return;
    }

    // Build a unique cache key from the URL.
    // IMPORTANT: include the authenticated user id. Some responses (e.g. the
    // channel list) are filtered per-user — a shared key would leak one user's
    // private-channel visibility to another. Keying by user keeps it correct.
    // e.g. "cache:<userId>:/api/workspaces/abc/channels"
    const userId = req.user?.id ?? "anon";
    const cacheKey = `cache:${userId}:${req.originalUrl}`;

    try {
      // Check if we have cached data
      const cachedData = await redisClient.get(cacheKey);

      if (cachedData) {
        // Cache HIT — return cached response
        logger.debug({ cacheKey }, "cache hit");
        res.json(JSON.parse(cachedData));
        return;
      }

      // Cache MISS — we need to run the actual route handler
      logger.debug({ cacheKey }, "cache miss");

      // Override res.json to intercept the response and cache it.
      //
      // ONLY 2xx RESPONSES ARE CACHED. This matters more than it looks: the
      // error handler also answers through res.json, so without this check a
      // 403/404/500 would be stored and then replayed for the rest of the TTL
      // — and replayed with status 200, since a cache hit only writes a body.
      // Concretely: deny a user access to a private channel, add them to it,
      // and they'd keep getting the stale denial until the entry expired.
      const originalJson = res.json.bind(res);
      res.json = ((data: unknown) => {
        const isSuccess = res.statusCode >= 200 && res.statusCode < 300;
        if (isSuccess) {
          redisClient
            .setEx(cacheKey, ttlSeconds, JSON.stringify(data))
            .catch((err) => logger.error({ err, cacheKey }, "cache write failed"));
        }
        return originalJson(data);
      }) as Response["json"];

      next();
    } catch (error) {
      // If Redis fails, just skip caching (don't break the app!)
      logger.error({ err: error }, "cache middleware error");
      next();
    }
  };
};

/**
 * Invalidate (delete) cache entries matching a pattern.
 * Called when data changes (e.g., new message sent to a channel).
 *
 * @param pattern - Redis key pattern, e.g., "cache:/api/channels/abc*"
 */
export async function invalidateCache(pattern: string): Promise<void> {
  try {
    // SCAN is better than KEYS for production (non-blocking)
    const keys: string[] = [];
    for await (const key of redisClient.scanIterator({ MATCH: pattern, COUNT: 100 })) {
      if (Array.isArray(key)) {
        keys.push(...key);
      } else {
        keys.push(key);
      }
    }
    if (keys.length > 0) {
      await redisClient.del(keys);
      logger.debug({ pattern, count: keys.length }, "cache invalidated");
    }
  } catch (error) {
    logger.error({ err: error, pattern }, "cache invalidation failed");
  }
}
