# ============================================
# DOCKERFILE — Production image for the chat backend
# ============================================
# Multi-stage build:
#   • builder — installs all deps, generates the Prisma client, compiles TS → JS
#   • runner  — a slimmer image that runs the compiled app as a non-root user
#
# openssl + libc6-compat are required by Prisma's query engine on Alpine.

# ---- Stage 1: build ----
FROM node:20-alpine AS builder

WORKDIR /app
RUN apk add --no-cache openssl libc6-compat

# Install dependencies first (better layer caching).
COPY package.json package-lock.json ./
RUN npm ci

# Generate the Prisma client (needs the schema).
COPY prisma ./prisma
RUN npx prisma generate

# Compile TypeScript.
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- Stage 2: runtime ----
FROM node:20-alpine AS runner

WORKDIR /app
RUN apk add --no-cache openssl libc6-compat

ENV NODE_ENV=production

# Copy dependencies (incl. generated Prisma client + CLI for migrate deploy),
# the compiled output, and the schema/migrations.
COPY package.json package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY docker-entrypoint.sh ./

# Run as an unprivileged user.
RUN chmod +x docker-entrypoint.sh \
    && addgroup -S nodejs \
    && adduser -S nodejs -G nodejs \
    && chown -R nodejs:nodejs /app
USER nodejs

EXPOSE 3000

# The entrypoint applies pending DB migrations, then execs the CMD.
ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
