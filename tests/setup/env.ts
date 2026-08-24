// ============================================
// JEST setupFiles — runs BEFORE any module (incl. src/config) is imported.
// ============================================
// This is the critical ordering guarantee: by assigning process.env here, the
// config module's `dotenv.config()` (which never overrides already-set vars)
// sees our test values, and the app boots in a deterministic test mode.

import { TEST_DATABASE_URL, TEST_REDIS_URL, TEST_JWT_SECRET } from "./testEnv";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.REDIS_URL = TEST_REDIS_URL;
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.JWT_EXPIRES_IN = "1h";
process.env.CORS_ORIGIN = "*";
process.env.LOG_LEVEL = "silent";
// Fastest allowed cost so bcrypt doesn't dominate integration test time.
process.env.BCRYPT_ROUNDS = "10";
