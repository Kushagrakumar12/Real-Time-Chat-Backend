// ============================================
// LOGGER — Structured logging with pino
// ============================================
// WHY NOT console.log?
// console.log writes unstructured text. In production you want:
//  - Structured JSON logs (so log aggregators like Datadog/Loki can parse them)
//  - Log levels (info/warn/error/debug) you can filter by
//  - Consistent fields (timestamp, level, request id)
//
// In development we pretty-print for readability; in production we emit JSON.

import pino from "pino";
import { config } from "../config";

export const logger = pino({
  level: config.logLevel,
  // Pretty-print only outside production (requires the pino-pretty dev dep).
  transport: config.isProduction
    ? undefined
    : {
        target: "pino-pretty",
        options: {
          colorize: true,
          translateTime: "SYS:HH:MM:ss",
          ignore: "pid,hostname",
        },
      },
  // Never log secrets even if they end up on an object we log.
  redact: {
    paths: ["req.headers.authorization", "password", "*.password", "token", "*.token"],
    censor: "[REDACTED]",
  },
});

export default logger;
