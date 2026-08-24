// ============================================
// JEST setupFilesAfterEnv (integration project) — runs per test file.
// ============================================
// Owns the per-file connection lifecycle and per-test data isolation:
//   • connect the Redis cache client once per file
//   • TRUNCATE every table before each test (clean slate, deterministic)
//   • flush Redis before each test (cache/presence keys don't leak between tests)
//   • disconnect everything after the file finishes

import { prisma } from "../../src/lib/prisma";
import { redisClient } from "../../src/lib/redis";

// Listed so TRUNCATE ... CASCADE covers the full graph in one statement.
const TABLES = [
  "messages",
  "channel_members",
  "channels",
  "workspace_members",
  "workspaces",
  "users",
];

beforeAll(async () => {
  if (!redisClient.isOpen) {
    await redisClient.connect();
  }
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${TABLES.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`
  );
  if (redisClient.isOpen) {
    await redisClient.flushDb();
  }
});

afterAll(async () => {
  if (redisClient.isOpen) {
    await redisClient.quit();
  }
  await prisma.$disconnect();
});
