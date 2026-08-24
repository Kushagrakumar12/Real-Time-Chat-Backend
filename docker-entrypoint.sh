#!/bin/sh
# ============================================
# DOCKER ENTRYPOINT
# ============================================
# Applies any pending database migrations, then hands off (exec) to the CMD
# (node dist/server.js). Running migrate deploy here — rather than in the
# Dockerfile — means migrations run against the real database at container
# start, once dependencies (postgres) are reachable.
#
# `exec` replaces the shell with node so signals (SIGTERM/SIGINT) reach the
# app directly and graceful shutdown works.

set -e

echo "▶ Applying database migrations (prisma migrate deploy)..."
npx prisma migrate deploy

echo "▶ Starting application..."
exec "$@"
