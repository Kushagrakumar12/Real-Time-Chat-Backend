// ============================================
// JEST CONFIG
// ============================================
// Two projects:
//   • unit        — pure logic, no external services. Fast, always runnable.
//   • integration — hits a real PostgreSQL + Redis (the test database).
//
// Run everything:      npm test            (serial — safe against a shared DB)
// Unit only:           npm run test:unit
// Integration only:    npm run test:integration
//
// The integration project provisions a clean schema in the `chatapp_test`
// database via globalSetup, and truncates tables between tests.

/** @type {import('ts-jest').JestConfigWithTsJest} */
const tsJest = ["ts-jest", { tsconfig: "tsconfig.jest.json" }];

const common = {
  testEnvironment: "node",
  rootDir: ".",
  setupFiles: ["<rootDir>/tests/setup/env.ts"],
  transform: { "^.+\\.ts$": tsJest },
  moduleFileExtensions: ["ts", "js", "json"],
  clearMocks: true,
};

module.exports = {
  projects: [
    {
      ...common,
      displayName: "unit",
      testMatch: ["<rootDir>/tests/unit/**/*.test.ts"],
    },
    {
      ...common,
      displayName: "integration",
      testMatch: ["<rootDir>/tests/integration/**/*.test.ts"],
      setupFilesAfterEnv: ["<rootDir>/tests/setup/integration.setup.ts"],
      globalSetup: "<rootDir>/tests/setup/globalSetup.ts",
      testTimeout: 30000,
    },
  ],
  collectCoverageFrom: ["src/**/*.ts", "!src/server.ts", "!src/**/*.d.ts"],
  coverageDirectory: "<rootDir>/coverage",
};
