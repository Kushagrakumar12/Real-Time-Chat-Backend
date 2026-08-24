// ============================================
// TEST ENVIRONMENT CONSTANTS
// ============================================
// A dedicated test database — NEVER the developer's real DATABASE_URL. We only
// honor an explicit TEST_DATABASE_URL override (used in CI); otherwise we point
// at a `chatapp_test` database that globalSetup wipes and recreates. This makes
// it impossible for `npm test` to accidentally truncate your development data.

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/chatapp_test?schema=public";

export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";

// Long + non-default so it passes even the production-strength secret check.
export const TEST_JWT_SECRET =
  "test-jwt-secret-please-do-not-use-in-production-0123456789";
