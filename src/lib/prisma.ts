// ============================================
// PRISMA CLIENT — Database connection singleton
// ============================================
// WHY SINGLETON?
// In development, hot-reloading can create multiple
// database connections (each reload = new PrismaClient).
// This exhausts your connection pool. The singleton
// pattern ensures we reuse ONE client instance.

import { PrismaClient } from "@prisma/client";

// Extend the global type to store our prisma instance
declare global {
  var prisma: PrismaClient | undefined;
}

// If a global instance exists, reuse it. Otherwise create new.
export const prisma =
  global.prisma ||
  new PrismaClient({
    log:
      process.env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"],
  });

// In development, save to global so hot reload reuses it
if (process.env.NODE_ENV !== "production") {
  global.prisma = prisma;
}
