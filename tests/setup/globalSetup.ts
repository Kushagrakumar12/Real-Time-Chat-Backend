// ============================================
// JEST globalSetup (integration project only) — runs ONCE before all tests.
// ============================================
// Brings the dedicated test database up to the current schema by applying the
// committed migrations — the exact same command the Docker entrypoint runs in
// production (`prisma migrate deploy`). Testing against migration output rather
// than a direct `db push` means a broken migration fails the suite instead of
// shipping.
//
// It is deliberately NON-destructive: no reset, no dropped tables. Per-test
// isolation comes from TRUNCATE in integration.setup.ts instead. Combined with
// the hard-wired test DATABASE_URL in testEnv.ts, running the suite can never
// damage development data.
//
// If migrations and schema.prisma ever drift, reset the test DB by hand:
//   DATABASE_URL=<test-url> npx prisma migrate reset

import { execSync } from "child_process";
import { TEST_DATABASE_URL } from "./testEnv";

export default async function globalSetup(): Promise<void> {
  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  });
}
