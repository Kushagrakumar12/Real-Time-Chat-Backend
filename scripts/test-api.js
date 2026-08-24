// ============================================
// API SMOKE TEST — exercises the REST surface against a running server
// ============================================
// Usage: node scripts/test-api.js  [BASE_URL]
//        BASE_URL defaults to http://localhost:3000
//
// This is a live smoke test, not a substitute for `npm test`. It walks the happy
// path a real client takes — register, login, create a workspace, invite a second
// user, create a channel, read history and search — and ASSERTS every step.
// Message *sending* is intentionally absent: it happens over the WebSocket, and
// scripts/socket-test.js covers it.
//
// Two properties matter here:
//
//  1. It ASSERTS. An earlier version printed "✅ all tests completed" even when
//     every request came back 401, which is worse than no script at all. Each
//     step now checks its status code and the script exits non-zero on the first
//     failure, so it is safe to use in a deploy gate.
//
//  2. It is IDEMPOTENT. Identities are suffixed with a per-run token, so it runs
//     cleanly against a database that already holds data instead of colliding
//     with leftovers from a previous run (409 "Username already taken").

const BASE_URL = process.argv[2] || "http://localhost:3000";

// Unique per run, so re-runs never collide with existing rows.
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

const PASSWORD = "password123";
const alice = {
  email: `alice-${RUN}@example.com`,
  username: `alice_${RUN}`,
  password: PASSWORD,
};
const bob = {
  email: `bob-${RUN}@example.com`,
  username: `bob_${RUN}`,
  password: PASSWORD,
};

let step = 0;
const failures = [];
// Set if anything comes back 429. The auth limiter allows 20 requests per 15
// minutes per IP by default, and this script spends 7 of them, so a few back-to-back
// runs will legitimately trip it. That is the limiter working, not a regression —
// but it would otherwise show up as a baffling wall of failures, so we say so.
let rateLimited = false;

/** Perform a request and return { status, body }. */
async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  // Health endpoints and errors are all JSON in this API, but never assume.
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
}

/**
 * Run one labelled step. `expect` is the required status code; `detail` renders
 * the interesting part of the payload so the output stays readable.
 */
async function check(label, expect, run, detail = () => "") {
  step += 1;
  const { status, body } = await run();
  const ok = status === expect;
  if (status === 429) rateLimited = true;
  const extra = ok ? detail(body) : ` ${JSON.stringify(body)}`;

  console.log(
    `${ok ? "✅" : "❌"} ${String(step).padStart(2)}. ${label}` +
      ` — ${status}${ok ? "" : ` (expected ${expect})`}${extra}`
  );

  if (!ok) failures.push(`${label}: got ${status}, expected ${expect}`);
  return body;
}

async function main() {
  console.log(`🧪 API smoke test against ${BASE_URL}`);
  console.log(`   run id: ${RUN}\n`);

  // ---- Liveness first: fail fast with a clear message if nothing is there ----
  await check(
    "Health check (liveness)",
    200,
    () => call("GET", "/health"),
    (b) => ` status=${b.status}`
  );

  await check(
    "Readiness check (db + redis)",
    200,
    () => call("GET", "/health/ready"),
    (b) => ` db=${b.checks?.database} redis=${b.checks?.redis}`
  );

  // ---- Auth ----
  const reg1 = await check(
    "Register Alice",
    201,
    () => call("POST", "/api/auth/register", { body: alice }),
    (b) => ` user=${b.data?.user?.username}`
  );
  const aliceToken = reg1.data?.token;

  const reg2 = await check(
    "Register Bob",
    201,
    () => call("POST", "/api/auth/register", { body: bob }),
    (b) => ` user=${b.data?.user?.username}`
  );
  const bobToken = reg2.data?.token;

  await check(
    "Reject duplicate username",
    409,
    () =>
      call("POST", "/api/auth/register", {
        body: { ...alice, email: `other-${RUN}@example.com` },
      }),
    () => " conflict correctly reported"
  );

  await check(
    "Reject a weak password (validation)",
    400,
    () =>
      call("POST", "/api/auth/register", {
        body: {
          email: `weak-${RUN}@example.com`,
          username: `weak_${RUN}`,
          password: "123",
        },
      }),
    () => " rejected"
  );

  await check(
    "Login as Alice",
    200,
    () =>
      call("POST", "/api/auth/login", {
        body: { email: alice.email, password: alice.password },
      }),
    (b) => ` user=${b.data?.user?.username}`
  );

  await check(
    "Reject a wrong password",
    401,
    () =>
      call("POST", "/api/auth/login", {
        body: { email: alice.email, password: "not-the-password" },
      }),
    () => " rejected"
  );

  await check(
    "Reject an unauthenticated request",
    401,
    () => call("GET", "/api/auth/me"),
    () => " rejected"
  );

  await check(
    "Get current user",
    200,
    () => call("GET", "/api/auth/me", { token: aliceToken }),
    (b) => ` user=${b.data?.username}`
  );

  // ---- Workspaces ----
  const ws = await check(
    "Create workspace",
    201,
    () =>
      call("POST", "/api/workspaces", {
        token: aliceToken,
        body: { name: `Engineering ${RUN}`, description: "Smoke test workspace" },
      }),
    (b) => ` id=${b.data?.id}`
  );
  const workspaceId = ws.data?.id;
  const inviteCode = ws.data?.inviteCode;

  await check(
    "List my workspaces",
    200,
    () => call("GET", "/api/workspaces", { token: aliceToken }),
    (b) => ` count=${b.data?.length}`
  );

  await check(
    "Bob joins via invite code",
    200,
    () =>
      call("POST", "/api/workspaces/join", {
        token: bobToken,
        body: { inviteCode },
      }),
    () => " joined"
  );

  const detail = await check(
    "Get workspace detail",
    200,
    () => call("GET", `/api/workspaces/${workspaceId}`, { token: aliceToken }),
    (b) => ` members=${b.data?.members?.length} channels=${b.data?.channels?.length}`
  );
  const generalChannelId = detail.data?.channels?.[0]?.id;

  // ---- Channels ----
  await check(
    "Create #random channel",
    201,
    () =>
      call("POST", `/api/workspaces/${workspaceId}/channels`, {
        token: aliceToken,
        body: { name: `random-${RUN}`, description: "Random stuff" },
      }),
    (b) => ` channel=${b.data?.name}`
  );

  await check(
    "List channels",
    200,
    () =>
      call("GET", `/api/workspaces/${workspaceId}/channels`, {
        token: aliceToken,
      }),
    (b) => ` channels=${b.data?.map((c) => c.name).join(", ")}`
  );

  // ---- Messages (read side only) ----
  // There is deliberately NO REST endpoint for creating a message: sending goes
  // over the WebSocket so that persistence and fan-out share one code path and
  // every connected client sees the message immediately. The REST surface is the
  // read side — history and search. scripts/socket-test.js covers the write side.
  await check(
    "Channel starts empty",
    200,
    () =>
      call("GET", `/api/channels/${generalChannelId}/messages`, {
        token: aliceToken,
      }),
    (b) => ` messages=${b.data?.messages?.length}`
  );

  await check(
    "History accepts a cursor + limit",
    200,
    () =>
      call("GET", `/api/channels/${generalChannelId}/messages?limit=10`, {
        token: aliceToken,
      }),
    (b) => ` messages=${b.data?.messages?.length} nextCursor=${b.data?.nextCursor}`
  );

  await check(
    "Search messages in the workspace",
    200,
    () =>
      call("GET", `/api/workspaces/${workspaceId}/messages/search?q=hello`, {
        token: aliceToken,
      }),
    (b) => ` results=${b.data?.length ?? b.data?.messages?.length ?? 0}`
  );

  // ---- Access control: a stranger must not see the workspace ----
  const stranger = await check(
    "Register a stranger",
    201,
    () =>
      call("POST", "/api/auth/register", {
        body: {
          email: `stranger-${RUN}@example.com`,
          username: `stranger_${RUN}`,
          password: PASSWORD,
        },
      }),
    (b) => ` user=${b.data?.user?.username}`
  );
  await check(
    "Non-member is denied the workspace",
    403,
    () =>
      call("GET", `/api/workspaces/${workspaceId}`, {
        token: stranger.data?.token,
      }),
    () => " denied"
  );

  // ---- Summary ----
  console.log("");
  if (failures.length) {
    console.error(`❌ ${failures.length} of ${step} checks failed:`);
    for (const f of failures) console.error(`   • ${f}`);
    if (rateLimited) {
      console.error(
        "\n⚠️  At least one failure was a 429. The Redis-backed auth limiter" +
          "\n   allows AUTH_RATE_LIMIT_MAX_REQUESTS (default 20) requests per" +
          "\n   AUTH_RATE_LIMIT_WINDOW_MS (default 15 min) per IP, and this script" +
          "\n   spends 7 of them. That is the limiter doing its job." +
          "\n   To get a clean run: wait for the window to roll over, raise the" +
          "\n   limit, or clear the counters with" +
          "\n     redis-cli --scan --pattern 'rl:auth:*' | xargs -r redis-cli del"
      );
    }
    process.exitCode = 1;
    return;
  }
  console.log(`✅ All ${step} checks passed.`);
  console.log("\n📡 For the realtime path, run: node scripts/socket-test.js");
}

main().catch((err) => {
  console.error(`\n❌ Smoke test aborted: ${err.message}`);
  console.error(`   Is the server running at ${BASE_URL}?`);
  process.exitCode = 1;
});
