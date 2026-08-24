// ============================================
// VALIDATION MIDDLEWARE — Zod request validation
// ============================================
// Validates req.body / req.query / req.params against a Zod schema BEFORE the
// request reaches the controller. This means controllers can trust their input
// and we get consistent 400 responses with field-level error details.
//
// A schema is a ZodObject with any of the keys { body, query, params }.
// Only `body` is written back (coerced/defaulted). query/params are validated
// but not reassigned, because Express 5 exposes req.query as a getter.

import { Request, Response, NextFunction } from "express";
import { ZodType } from "zod";
import { ValidationError } from "../utils/errors";

interface RequestSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

export const validate = (schemas: RequestSchemas) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const details: { field: string; message: string }[] = [];

    for (const key of ["body", "query", "params"] as const) {
      const schema = schemas[key];
      if (!schema) continue;

      const result = schema.safeParse(req[key]);
      if (!result.success) {
        for (const issue of result.error.issues) {
          const path = [key, ...issue.path].join(".");
          details.push({ field: path, message: issue.message });
        }
      } else if (key === "body") {
        // Safe to reassign — body is a normal writable property.
        req.body = result.data;
      }
    }

    if (details.length > 0) {
      return next(new ValidationError(details));
    }

    next();
  };
};
