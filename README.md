# 🚀 Real-Time Chat Backend

[![CI](https://github.com/Kushagrakumar12/Real-Time-Chat-Backend/actions/workflows/ci.yml/badge.svg)](https://github.com/Kushagrakumar12/Real-Time-Chat-Backend/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](https://www.typescriptlang.org/)

A Slack-like chat backend built with Node.js and TypeScript — workspaces, public
and private channels, and real-time messaging over WebSockets. Messages are
persisted in PostgreSQL and broadcast across every server instance through the
Socket.IO Redis adapter, so the app scales horizontally without sticky state.

Covered by **110 automated tests** (unit + integration against real Postgres and
Redis) plus an end-to-end job that boots the production image in CI.

> **No frontend required to see it work.** `npm run demo` gives you a terminal
> chat client — open two windows and type. See [Try the Demo](#-try-the-demo).

## ✨ Features

- **Workspaces** with invite codes, member roles (ADMIN / MEMBER), and an
  automatic `#general` channel
- **Public and private channels** backed by a real membership table, with one
  authorization path shared by REST and WebSockets
- **Real-time messaging** over Socket.IO — JWT-authenticated handshake, room-based
  fan-out, typing indicators, and reference-counted presence
- **Horizontal scalability** via `@socket.io/redis-adapter`, which relays every
  room broadcast across instances
- **Cursor-based pagination** for message history and full-text-ish search scoped
  to channels you can actually see
- **Redis response caching** with short TTLs, invalidated on write (only 2xx
  responses are ever cached)
- **Redis-backed rate limiting**, so the limit holds across instances instead of
  per-process
- **Fail-fast configuration** — a missing or weak secret stops the boot instead of
  falling back to a default
- **Operational basics**: structured JSON logs with request IDs, liveness and
  readiness probes, graceful shutdown, and a non-root multi-stage Docker image

## 📋 Table of Contents

- [Architecture Overview](#-architecture-overview)
- [Tech Stack](#-tech-stack)
- [Access Control Model](#-access-control-model)
- [Setup & Installation](#-setup--installation)
- [Try the Demo](#-try-the-demo)
- [Configuration](#-configuration)
- [API Documentation](#-api-documentation)
- [WebSocket Events](#-websocket-events)
- [Testing](#-testing)
- [Deployment](#-deployment)
- [Project Structure](#-project-structure)

---

## 🏗 Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                        CLIENTS                              │
│   (Browser / Mobile / Postman)                              │
└──────────┬───────────────────────────┬──────────────────────┘
           │ HTTP (REST API)           │ WebSocket (Socket.IO)
           ▼                           ▼
┌────────────────────┐     ┌──────────────────────┐
│   Express Server   │     │   Socket.IO Server   │
│                    │     │                      │
│  ┌──────────────┐  │     │  ┌────────────────┐  │
│  │ Auth Routes  │  │     │  │ Handshake auth │  │
│  │ Workspace    │  │     │  │ Join Workspace │  │
│  │ Channel      │  │     │  │ Join Channel   │  │
│  │ Message      │  │     │  │ Send Message   │  │
│  └──────┬───────┘  │     │  │ Typing Status  │  │
│         │          │     │  └───────┬────────┘  │
│  ┌──────▼───────┐  │     │  ┌───────▼────────┐  │
│  │ Middleware   │  │     │  │ @socket.io/    │  │
│  │ • Auth (JWT) │  │     │  │ redis-adapter  │  │
│  │ • Validate   │  │     │  │ (cross-instance│  │
│  │ • Rate Limit │  │     │  │  broadcasting) │  │
│  │ • Cache      │  │     │  └───────┬────────┘  │
│  └──────────────┘  │     └──────────┼───────────┘
└────────┬───────────┘                │
         │                            │
         ▼                            ▼
┌────────────────┐         ┌──────────────────┐
│  PostgreSQL    │         │     Redis        │
│  (Persistence) │         │  • Adapter       │
│  • Users       │         │    pub/sub       │
│  • Workspaces  │         │  • Cache         │
│  • Channels    │         │  • Online Users  │
│  • ChannelMbrs │         │  • Rate limits   │
│  • Messages    │         │  (In-Memory)     │
└────────────────┘         └──────────────────┘
```

### How Data Flows

1. **REST API Flow** (Create workspace, login, fetch history):

   ```
   Client → HTTP Request → Express Middleware → Route Handler → Prisma ORM → PostgreSQL
             (log, helmet, cors, rate limit, auth, validate, cache)
   ```

2. **Real-Time Message Flow** (Send/receive messages):

   ```
   Client A emits message:send
     → Socket.IO server receives it
     → Authorizes (workspace membership + private-channel access)
     → Saves to PostgreSQL (source of truth)
     → io.to("channel:<id>").emit("message:new", message)
     → The Redis adapter relays that room emit to every other instance
     → Each instance delivers to its own connected sockets in that room
     → Clients B, C, D... receive the message instantly
     → Cached message history for the channel is invalidated
   ```

3. **Caching Flow** (Frequently read data):
   ```
   Client requests channel list
     → Check Redis cache → HIT? Return cached data (fast!)
     → MISS? Query PostgreSQL → Store in Redis → Return data
     (Only 2xx responses are cached — never errors.)
   ```

---

## 🛠 Tech Stack

| Technology     | Role in this project                                           |
| -------------- | -------------------------------------------------------------- |
| **Node.js 20** | Runtime — non-blocking I/O suits many concurrent sockets       |
| **TypeScript** | Strict mode across `src/` and `tests/`                         |
| **Express 5**  | HTTP routing and middleware pipeline                           |
| **Socket.IO**  | WebSocket transport, rooms, reconnection, polling fallback     |
| **PostgreSQL** | Durable store for users, workspaces, channels and messages     |
| **Prisma**     | Type-safe ORM and versioned SQL migrations                     |
| **Redis**      | Adapter pub/sub, response cache, presence, rate-limit counters |
| **JWT**        | Stateless auth for both HTTP requests and the socket handshake |
| **Zod**        | Runtime validation of environment variables and every request  |
| **pino**       | Structured JSON logging with per-request IDs                   |
| **Jest**       | Unit tests plus integration tests against real Postgres/Redis  |
| **Docker**     | Multi-stage image; Compose brings up the whole stack           |

---

## 🔐 Access Control Model

Three layers, checked in this order. The REST and WebSocket layers both funnel
through `getChannelAccess()` in `src/services/channel.service.ts`, so they cannot
disagree.

| Layer                | Rule                                                                        |
| -------------------- | --------------------------------------------------------------------------- |
| **Workspace**        | Every workspace/channel/message operation requires a `WorkspaceMember` row. |
| **Public channel**   | Implicitly readable and postable by **every** workspace member.             |
| **Private channel**  | Additionally requires a `ChannelMember` row for that user.                  |
| **Private creation** | Only a workspace **ADMIN** may create a private channel.                    |
| **Channel creator**  | Automatically enrolled as a `ChannelMember`.                                |

Consequences that are enforced and tested:

- Private channels are **omitted** from `GET /channels` for non-members (not 403'd — invisible).
- Message history and **search results** never leak private-channel content.
- `join:channel` and `message:send` are authorized independently — you cannot post
  to a channel by skipping the join.
- Adding a member invalidates the cached channel list immediately, so access
  appears without waiting out a TTL.
- `#general` cannot be deleted; deletion otherwise requires workspace ADMIN.

---

## 🚀 Setup & Installation

### Prerequisites

- **Docker** and **Docker Compose v2** (`docker compose version`)
- For local development: **Node.js** v20+ (`node --version`) and **npm**

### Option A — Run the whole stack in Docker (closest to production)

```bash
# 1. Clone the repository
git clone https://github.com/Kushagrakumar12/Real-Time-Chat-Backend.git
cd Real-Time-Chat-Backend

# 2. Build and start app + PostgreSQL + Redis
docker compose up -d --build

# 3. Watch the logs (the entrypoint runs migrations, then boots the server)
docker compose logs -f app
```

The app waits for Postgres and Redis to report healthy, applies
`prisma migrate deploy`, and then listens on **http://localhost:3000**
(WebSocket on the same port).

`JWT_SECRET`, `CORS_ORIGIN` and `LOG_LEVEL` are read from your shell if set —
override the dev placeholder before exposing this anywhere:

```bash
JWT_SECRET="$(openssl rand -hex 32)" CORS_ORIGIN="https://app.example.com" \
  docker compose up -d --build
```

> **Gotcha:** Docker Compose also interpolates `${JWT_SECRET}` from a `.env` file
> in the project root, and it wins over the placeholder in `docker-compose.yml`.
> If your local `.env` still carries a sample secret, the container runs with
> `NODE_ENV=production` and refuses to boot with
> `JWT_SECRET must be a strong, non-default value of at least 32 characters in production`.
> That is the fail-fast check doing its job, not a bug — pass a real secret on the
> command line as shown above, or put one in `.env`.

Useful commands:

```bash
docker compose ps            # container + health status
docker compose logs -f app   # follow app logs
docker compose down          # stop (keeps data volumes)
docker compose down -v       # stop and DELETE the database volume
```

### Option B — Local dev server, dependencies in Docker

```bash
# 1. Install dependencies
npm install

# 2. Start only PostgreSQL and Redis
docker compose up -d postgres redis

# 3. Set up environment variables
cp .env.example .env
# Defaults work for local development

# 4. Apply migrations to the dev database
npm run prisma:migrate

# 5. Start the hot-reloading dev server
npm run dev
```

### Verify It Works

```bash
# Liveness — is the process up?
curl http://localhost:3000/health

# Readiness — can it actually reach PostgreSQL and Redis?
curl http://localhost:3000/health/ready

# REST smoke test — 21 assertions across auth, workspaces, channels, history
node scripts/test-api.js          # or: npm run smoke:rest

# Realtime smoke test — 14 assertions across handshake, presence, fan-out,
# persistence, typing indicators and access control
node scripts/socket-test.js       # or: npm run smoke:ws
```

Both scripts **assert** and exit non-zero on the first broken expectation, so
they are safe to use as a post-deploy gate. Both are self-contained — they
provision their own users, workspace and channels with a per-run id, so you can
run them repeatedly against a database that already holds data. Point them at
another host by passing a base URL: `node scripts/test-api.js https://chat.example.com`.

> Note: the auth limiter allows `AUTH_RATE_LIMIT_MAX_REQUESTS` (default 20)
> register/login attempts per window per IP, and each script spends a handful.
> Back-to-back runs can legitimately trip it — the scripts detect the 429 and
> tell you how to clear the counters.

---

## 💬 Try the Demo

This is a backend with no user interface, which makes "does the real-time part
actually work?" hard to _see_. The smoke scripts prove it automatically, but a
green checklist isn't the same as watching your own words appear in another
window. So there's a terminal chat client:

```bash
# Terminal 1 — creates a workspace and prints an invite code
npm run demo -- alice

# Terminal 2 — join using the code Terminal 1 printed
npm run demo -- bob <inviteCode>
```

Type in either window and it lands in the other, along with typing indicators
and presence. Recent history is re-fetched over REST on join, so you can see
that messages were genuinely persisted and not just relayed.

Once you're in:

| Command    | Effect                   |
| ---------- | ------------------------ |
| `/who`     | List who is online       |
| `/history` | Re-print recent messages |
| `/quit`    | Leave                    |

**Proving horizontal scale.** Point a second client at a _different_ server
instance and messages still cross, because the Redis adapter — not in-process
memory — carries the fan-out:

```bash
# Start a second instance on another port, same Postgres and Redis
PORT=3001 npm run dev

# Connect a third user to that instance
BASE_URL=http://localhost:3001 npm run demo -- carol <inviteCode>
```

Carol is connected to a different Node process than Alice, and still sees every
message. That is the `@socket.io/redis-adapter` claim demonstrated rather than
asserted.

> The demo uses predictable identities (`<name>@demo.local`, fixed password) so
> re-runs reuse the same user. It's a local development tool — point it only at
> a local stack.

---

## ⚙️ Configuration

All variables are validated at startup by `src/config/index.ts`. Anything
invalid stops the boot with a printed list of problems. Copy `.env.example` to
`.env` to get started.

| Variable                       | Required | Default                  | Description                                                                         |
| ------------------------------ | -------- | ------------------------ | ----------------------------------------------------------------------------------- |
| `PORT`                         | no       | `3000`                   | HTTP + WebSocket port.                                                              |
| `NODE_ENV`                     | no       | `development`            | `development` \| `test` \| `production`.                                            |
| `DATABASE_URL`                 | **yes**  | —                        | PostgreSQL connection string.                                                       |
| `REDIS_URL`                    | no       | `redis://localhost:6379` | Redis connection string.                                                            |
| `JWT_SECRET`                   | **yes**  | —                        | Token signing key. In production: non-default and **≥32 chars**, or no boot.        |
| `JWT_EXPIRES_IN`               | no       | `7d`                     | Token lifetime.                                                                     |
| `CORS_ORIGIN`                  | no       | `*`                      | Comma-separated allowed origins, or `*`. Credentials are enabled only when not `*`. |
| `RATE_LIMIT_WINDOW_MS`         | no       | `900000`                 | General API window (15 min).                                                        |
| `RATE_LIMIT_MAX_REQUESTS`      | no       | `100`                    | Requests per window per IP for `/api/*`.                                            |
| `AUTH_RATE_LIMIT_WINDOW_MS`    | no       | `900000`                 | Auth window (15 min).                                                               |
| `AUTH_RATE_LIMIT_MAX_REQUESTS` | no       | `20`                     | Register/login attempts per window per IP.                                          |
| `BCRYPT_ROUNDS`                | no       | `12`                     | Password hashing cost (min 10, max 15).                                             |
| `MESSAGE_MAX_LENGTH`           | no       | `4000`                   | Maximum message characters.                                                         |
| `LOG_LEVEL`                    | no       | `info`                   | `fatal` \| `error` \| `warn` \| `info` \| `debug` \| `trace` \| `silent`.           |

The test suite ignores these and uses `TEST_DATABASE_URL` / `TEST_REDIS_URL`
instead — see [Testing](#-testing).

---

## 📡 API Documentation

Every response uses the same envelope:

```jsonc
// success
{ "success": true, "data": { ... } }

// failure (validation errors also carry "details")
{ "success": false, "error": "Message content is required" }
```

### Health

| Method | Endpoint        | Auth | Description                                                                    |
| ------ | --------------- | ---- | ------------------------------------------------------------------------------ |
| GET    | `/health`       | No   | Liveness: `{status, uptime, timestamp}`. Never touches dependencies.           |
| GET    | `/health/ready` | No   | Readiness: pings PostgreSQL **and** Redis. `200` when both are up, else `503`. |

### Authentication

| Method | Endpoint             | Body                          | Auth | Description    |
| ------ | -------------------- | ----------------------------- | ---- | -------------- |
| POST   | `/api/auth/register` | `{email, username, password}` | No   | Create account |
| POST   | `/api/auth/login`    | `{email, password}`           | No   | Get JWT token  |
| GET    | `/api/auth/me`       | —                             | Yes  | Get profile    |

### Workspaces

| Method | Endpoint                      | Body                  | Auth | Description           |
| ------ | ----------------------------- | --------------------- | ---- | --------------------- |
| POST   | `/api/workspaces`             | `{name, description}` | Yes  | Create workspace      |
| GET    | `/api/workspaces`             | —                     | Yes  | List my workspaces    |
| GET    | `/api/workspaces/:id`         | —                     | Yes  | Get workspace details |
| POST   | `/api/workspaces/join`        | `{inviteCode}`        | Yes  | Join via invite       |
| GET    | `/api/workspaces/:id/members` | —                     | Yes  | List members          |

Creating a workspace makes you its **ADMIN** and creates a `#general` channel.

### Channels

| Method | Endpoint                                       | Body                             | Auth                   | Description                          |
| ------ | ---------------------------------------------- | -------------------------------- | ---------------------- | ------------------------------------ |
| POST   | `/api/workspaces/:wsId/channels`               | `{name, description, isPrivate}` | Yes (Admin if private) | Create channel (name lowercased)     |
| GET    | `/api/workspaces/:wsId/channels`               | —                                | Yes                    | List visible channels                |
| GET    | `/api/workspaces/:wsId/channels/:chId`         | —                                | Yes                    | Get channel                          |
| DELETE | `/api/workspaces/:wsId/channels/:chId`         | —                                | Yes (Admin)            | Delete channel (not `#general`)      |
| GET    | `/api/workspaces/:wsId/channels/:chId/members` | —                                | Yes                    | List channel members                 |
| POST   | `/api/workspaces/:wsId/channels/:chId/members` | `{userId}`                       | Yes                    | Add a member (grants private access) |

### Messages

| Method | Endpoint                                | Query               | Auth | Description                     |
| ------ | --------------------------------------- | ------------------- | ---- | ------------------------------- |
| GET    | `/api/channels/:chId/messages`          | `?cursor=&limit=50` | Yes  | Message history, newest first   |
| GET    | `/api/workspaces/:wsId/messages/search` | `?q=hello&limit=20` | Yes  | Search accessible channels only |

Messages are **written** over the WebSocket (`message:send`) and **read** over REST,
so persistence and fan-out share a single code path.

### Example: Register + Create Workspace

```bash
# Register
curl -X POST http://localhost:3000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"test@test.com","username":"testuser","password":"pass123"}'

# Response: { "success": true, "data": { "user": {...}, "token": "eyJ..." } }

# Create workspace (use the token from above)
curl -X POST http://localhost:3000/api/workspaces \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_TOKEN_HERE" \
  -d '{"name":"My Team","description":"Engineering workspace"}'
```

---

## 🔌 WebSocket Events

Connect with the JWT in the handshake `auth.token`. A missing token is rejected
with `Authentication required`, a bad one with `Invalid token`, and a valid token
for a deleted user with `User not found`.

### Client → Server (emit)

| Event            | Payload                | Description            |
| ---------------- | ---------------------- | ---------------------- |
| `join:workspace` | `workspaceId` (string) | Join a workspace room  |
| `join:channel`   | `channelId` (string)   | Join a channel room    |
| `leave:channel`  | `channelId` (string)   | Leave a channel room   |
| `message:send`   | `{channelId, content}` | Send a message         |
| `typing:start`   | `channelId` (string)   | Start typing indicator |
| `typing:stop`    | `channelId` (string)   | Stop typing indicator  |

### Server → Client (on)

| Event          | Payload                          | Description               |
| -------------- | -------------------------------- | ------------------------- |
| `message:new`  | `{id, content, user, createdAt}` | New message received      |
| `users:online` | `string[]` (userIds)             | Online users list updated |
| `typing:start` | `{userId, username}`             | Someone started typing    |
| `typing:stop`  | `{userId}`                       | Someone stopped typing    |
| `error`        | `{message}`                      | Error occurred            |

Notes worth knowing:

- **Presence is reference-counted.** Three browser tabs count as one online user;
  closing one tab does not mark you offline.
- **Typing is room-gated, not DB-gated.** Typing events are relayed only if the
  socket has already joined the channel room — and that join was access-checked.
  No database query per keystroke.
- **Message content is trimmed**, rejected when empty, and rejected above
  `MESSAGE_MAX_LENGTH`.

### Connection Example (JavaScript client)

```javascript
import { io } from "socket.io-client";

// Connect with JWT token
const socket = io("http://localhost:3000", {
  auth: { token: "your-jwt-token" },
});

// Join workspace and channel
socket.emit("join:workspace", "workspace-id-here");
socket.emit("join:channel", "channel-id-here");

// Listen for new messages
socket.on("message:new", (message) => {
  console.log(`${message.user.username}: ${message.content}`);
});

// Send a message
socket.emit("message:send", {
  channelId: "channel-id-here",
  content: "Hello World!",
});

// Track online users
socket.on("users:online", (userIds) => {
  console.log("Online users:", userIds);
});

// Server-side authorization failures arrive here
socket.on("error", ({ message }) => console.error(message));
```

---

## 🧪 Testing

**110 tests: 33 unit + 77 integration.**

```bash
npm test                   # unit, then integration
npm run test:unit          # pure logic — no database, no Redis, fast
npm run test:integration   # real Postgres + Redis (--runInBand)
npm run test:coverage
```

Unit tests cover the error classes, helpers, the `validate` middleware and every
Zod validator. Integration tests drive the real Express app through supertest and
the real Socket.IO server through actual `socket.io-client` connections — the
handshake, room joins, authorization checks, broadcasts, typing relay and
presence are all exercised the way they run in production.

### The test database is separate, on purpose

The suite would otherwise wipe your development data. Three safeguards:

1. `tests/setup/env.ts` runs as a Jest `setupFiles` entry, so it pins
   `NODE_ENV=test` and the test connection strings **before** `src/config` is
   ever imported.
2. The database name is hard-wired to **`chatapp_test`** — a suite pointed at
   `chatapp` fails rather than truncating it.
3. `tests/setup/globalSetup.ts` runs `npx prisma migrate deploy` against that
   database — the same non-destructive command the Docker entrypoint uses, which
   also means the migrations themselves are under test.

Between tests, tables are truncated with `RESTART IDENTITY CASCADE` and Redis is
flushed, so no test can see another's data. Integration tests run with
`--runInBand` because they share those two resources.

Prerequisites: Postgres and Redis reachable, a `chatapp_test` database, and
`TEST_DATABASE_URL` / `TEST_REDIS_URL` set (both default to localhost).

### Quality gates

```bash
npm run typecheck      # tsc --noEmit, strict mode
npm run lint           # ESLint 9 flat config
npm run format:check   # Prettier
npm run build          # tsc → dist/
```

CI (`.github/workflows/ci.yml`) runs three jobs on every push and PR:

| Job                | What it proves                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **build-and-test** | Format, lint, typecheck, build, and all 110 tests against `postgres:16-alpine` + `redis:7-alpine` service containers.                                      |
| **docker**         | The image builds, and **refuses to start** without a valid `JWT_SECRET`.                                                                                   |
| **e2e**            | The real image boots with `NODE_ENV=production` against a real stack, then both smoke scripts run against it — and rate-limit counters must land in Redis. |

The `e2e` job exists because of a real bug. The Jest suites run with
`NODE_ENV=test`, where the rate limiters are skipped and fall back to the
in-memory store — so the Redis store path had **no coverage in the one mode that
matters**. A defect hid there: the Redis store issued `SCRIPT LOAD` at import
time, before the client had connected, and the rejected promise was cached for
the life of the process — every `/api/*` request returned `500` while `/health`
stayed green. The job asserts a clean boot with no premature Redis commands,
drives the full REST and WebSocket surface, and verifies `rl:*` keys actually
appear in Redis rather than the limiter silently degrading to per-process memory.

---

## 🚢 Deployment

The app is a stateless container. It needs three things: a PostgreSQL database, a
Redis instance, and somewhere to run the image. Migrations apply themselves —
`docker-entrypoint.sh` runs `prisma migrate deploy` before the server starts, so a
deploy never needs a manual schema step.

```bash
docker build -t chat-backend .

docker run -d -p 3000:3000 \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgresql://user:pass@db-host:5432/chatapp" \
  -e REDIS_URL="redis://redis-host:6379" \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -e CORS_ORIGIN="https://app.example.com" \
  chat-backend
```

Anywhere that runs a container works — Railway, Render, Fly.io, ECS, Cloud Run or
a plain VPS. Managed Postgres and Redis are worth the money; running your own
inside the same container is how you lose data.

### Pre-flight checklist

| ✅  | Item                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- |
|     | `JWT_SECRET` set to a real random value (`openssl rand -hex 32`). The server **refuses to boot** in production without one.             |
|     | `CORS_ORIGIN` set to your actual frontend origin(s), not `*`. Credentials are only enabled when it isn't `*`.                           |
|     | TLS terminated at the load balancer. Point liveness at `/health` and readiness at `/health/ready`.                                      |
|     | Sticky sessions **or** WebSocket-only transport at the load balancer, so the polling→WebSocket upgrade handshake lands on one instance. |
|     | `DATABASE_URL` and `REDIS_URL` point at managed instances, not containers in the same task.                                             |
|     | JSON logs shipped to an aggregator; alert on `/health/ready` returning `503`.                                                           |

### Scaling out

Nothing about running more than one instance needs a code change — that's the
point of the Redis adapter. Run `N` replicas behind a load balancer against the
same Postgres and Redis, and room broadcasts, presence counts and rate-limit
counters all stay consistent because none of them live in process memory. The
`npm run demo` cross-instance walkthrough in [Try the Demo](#-try-the-demo)
demonstrates this locally.

### Known limitations

Worth stating plainly rather than discovering in production:

- **Search is `ILIKE`**, not a real full-text index. Fine at this size; Postgres
  `tsvector` is the next step.
- **No refresh tokens.** A JWT is valid for its full lifetime and cannot be
  revoked — logout is client-side only. A Redis denylist or short-lived access
  tokens would fix it.
- **No file uploads, threads, reactions or DMs.** Scope was deliberately kept to
  workspaces → channels → messages.
- **Presence can drift.** An instance killed without a clean shutdown may leak an
  online count until its Redis keys expire.

---

## 📁 Project Structure

```
Real-Time-Chat-Backend/
├── .github/workflows/ci.yml           # Lint, typecheck, test, image build, e2e
├── prisma/
│   ├── migrations/                    # Versioned SQL migrations
│   └── schema.prisma                  # Database models
├── scripts/
│   ├── demo-chat.js                   # Terminal chat client (npm run demo)
│   ├── test-api.js                    # Assertive REST smoke script
│   └── socket-test.js                 # Assertive WebSocket smoke script
├── src/
│   ├── config/index.ts                # Zod-validated env (fails fast)
│   ├── controllers/                   # auth, workspace, channel, message
│   ├── lib/
│   │   ├── logger.ts                  # pino structured logger
│   │   ├── prisma.ts                  # Database client (singleton)
│   │   └── redis.ts                   # 3 clients: cache + adapter pub/sub
│   ├── middleware/
│   │   ├── auth.ts                    # JWT authentication
│   │   ├── cache.ts                   # Redis response caching (2xx only)
│   │   ├── errorHandler.ts            # Global error handler
│   │   ├── rateLimiter.ts             # Redis-backed rate limiting
│   │   └── validate.ts                # Zod request validation
│   ├── routes/                        # URL → controller mapping
│   ├── services/
│   │   ├── channel.service.ts         # Single source of channel authorization
│   │   └── onlineUsers.service.ts     # Redis presence (ref-counted)
│   ├── socket/index.ts                # WebSocket handlers + Redis adapter
│   ├── utils/                         # Error classes, helpers
│   ├── validators/                    # Zod request schemas
│   ├── app.ts                         # Express configuration + health probes
│   └── server.ts                      # Entry point
├── tests/
│   ├── integration/                   # Real Postgres + Redis, real sockets
│   ├── setup/                         # Env pinning, migrate deploy, truncation
│   └── unit/                          # Pure logic, no I/O
├── .env.example                       # Template for local configuration
├── Dockerfile                         # Multi-stage build, non-root runtime
├── docker-compose.yml                 # app + PostgreSQL + Redis
├── docker-entrypoint.sh               # Runs migrations, then starts the server
├── eslint.config.js                   # ESLint 9 flat config
└── jest.config.js                     # Two projects: unit + integration
```

---

## 📄 License

[MIT](LICENSE) © Kushagra Kumar
