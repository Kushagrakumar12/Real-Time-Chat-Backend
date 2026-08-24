// ============================================
// ESLINT — flat config (ESLint 9)
// ============================================
// Base is the non-type-checked recommended set. `recommendedTypeChecked` was
// tried and rejected: Express types `req.body` as `any` and Prisma returns wide
// generated types, so the no-unsafe-* family fires dozens of times on perfectly
// correct code. A linter that cries wolf gets ignored.
//
// The two type-aware rules that DO earn their cost are added back explicitly:
// floating and misused promises are silent failures — an unhandled rejection or
// a response sent before the await finished — and nothing else catches them.

const js = require("@eslint/js");
const tseslint = require("typescript-eslint");

module.exports = tseslint.config(
  {
    // Build output, deps, and generated files are not ours to lint.
    ignores: [
      "dist/**",
      "node_modules/**",
      "coverage/**",
      "prisma/migrations/**",
      "scripts/**",
      "eslint.config.js",
      "jest.config.js",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts", "tests/**/*.ts"],
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.jest.json"],
        tsconfigRootDir: __dirname,
      },
    },
    rules: {
      // The type-aware rules worth the parse cost.
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        // Passing an async function to an event handler that ignores the return
        // value is idiomatic for socket.io and Express; the handlers here catch
        // their own errors. Only the *conditional* misuse is a real bug.
        { checksVoidReturn: false },
      ],
      "@typescript-eslint/await-thenable": "error",

      // Unused variables are usually a leftover or a typo. A leading underscore
      // is the deliberate opt-out, which Express middleware signatures need
      // constantly (_req, _res, next).
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],

      // Explicit `any` is sometimes the honest answer at a library boundary.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    files: ["src/**/*.ts"],
    // This codebase logs through pino (src/lib/logger.ts) so output stays
    // structured and level-filtered. src/config/index.ts is the one exception —
    // it runs before the logger exists — and opts out inline.
    rules: { "no-console": "error" },
  }
);
