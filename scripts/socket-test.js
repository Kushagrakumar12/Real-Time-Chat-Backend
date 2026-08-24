// ============================================
// WEBSOCKET SMOKE TEST — exercises the realtime path against a running server
// ============================================
// Usage: node scripts/socket-test.js  [BASE_URL]
//        BASE_URL defaults to http://localhost:3000
//
// Simulates two users chatting and ASSERTS that the realtime contract holds:
// authenticated handshake, presence, room-scoped fan-out, typing indicators,
// message persistence, and access control on a private channel.
//
// Two properties matter here, and the previous version had neither:
//
//  1. It ASSERTS. The old script printed "✅ WebSocket test completed!" and
//     exited 0 whether or not a single message was ever delivered — it only
//     logged whatever arrived. Every expectation below now waits for a specific
//     event with a timeout, and the script exits non-zero if one never lands.
//
//  2. It is SELF-CONTAINED. It provisions its own users, workspace and channels
//     rather than depending on rows a previous run of test-api.js left behind.

const { io } = require("socket.io-client");

const BASE_URL = process.argv[2] || "http://localhost:3000";
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const PASSWORD = "password123";

// Generous enough to absorb a cold Docker container, tight enough to fail fast.
const EVENT_TIMEOUT = 5000;

let step = 0;
const failures = [];
const sockets = [];

function record(ok, label, extra = "") {
  step += 1;
  console.log(`${ok ? "✅" : "❌"} ${String(step).padStart(2)}. ${label}${extra}`);
  if (!ok) failures.push(label);
}

/** Assert a condition synchronously. */
function expect(ok, label, extra = "") {
  record(ok, label, extra);
}

/**
 * Resolve with the first `event` payload that satisfies `predicate`, or reject
 * after EVENT_TIMEOUT. This is the core of the rewrite: waiting for a specific
 * event is what turns "we logged whatever showed up" into a real assertion.
 */
function waitFor(socket, event, predicate = () => true, timeout = EVENT_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const onEvent = (payload) => {
      if (!predicate(payload)) return;
      cleanup();
      resolve(payload);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out after ${timeout}ms waiting for "${event}"`));
    }, timeout);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off(event, onEvent);
    };
    socket.on(event, onEvent);
  });
}

/** Await an event and turn the outcome into a pass/fail line. */
async function expectEvent(label, socket, event, predicate, detail = () => "") {
  try {
    const payload = await waitFor(socket, event, predicate);
    record(true, label, detail(payload));
    return payload;
  } catch (err) {
    record(false, label, ` — ${err.message}`);
    return null;
  }
}

/**
 * Wait for a socket to be connected.
 *
 * `connect` is a one-shot event, so a plain waitFor() races: if this socket
 * finishes its handshake while we were awaiting a *different* socket, the event
 * has already fired and no listener will ever see it. Check the flag first.
 */
async function expectConnected(label, socket) {
  if (socket.connected) {
    record(true, label, " — already connected");
    return;
  }
  await expectEvent(label, socket, "connect");
}

/** Assert that an event does NOT arrive within the window. */
async function expectNoEvent(label, socket, event, window = 800) {
  try {
    await waitFor(socket, event, () => true, window);
    record(false, label, " — event arrived but should not have");
  } catch {
    record(true, label, " — correctly silent");
  }
}

async function api(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  if (res.status === 429) {
    throw new Error(
      "auth rate limit hit (429). The Redis-backed limiter allows " +
        "AUTH_RATE_LIMIT_MAX_REQUESTS per window per IP. Wait for the window to " +
        "roll over, raise the limit, or clear the counters:\n" +
        "  redis-cli --scan --pattern 'rl:auth:*' | xargs -r redis-cli del"
    );
  }
  return { status: res.status, body: parsed };
}

async function register(name) {
  const { status, body } = await api("POST", "/api/auth/register", {
    body: {
      email: `${name}-${RUN}@example.com`,
      username: `${name}_${RUN}`,
      password: PASSWORD,
    },
  });
  if (status !== 201) {
    throw new Error(`register ${name} failed: ${status} ${JSON.stringify(body)}`);
  }
  return { token: body.data.token, user: body.data.user };
}

function connect(token) {
  const socket = io(BASE_URL, { auth: { token }, transports: ["websocket"] });
  sockets.push(socket);
  return socket;
}

async function main() {
  console.log(`🧪 WebSocket smoke test against ${BASE_URL}`);
  console.log(`   run id: ${RUN}\n`);

  // ---- Provision our own fixtures over REST ----
  const alice = await register("alice");
  const bob = await register("bob");
  const stranger = await register("stranger");

  const ws = await api("POST", "/api/workspaces", {
    token: alice.token,
    body: { name: `Realtime ${RUN}` },
  });
  if (ws.status !== 201) throw new Error(`workspace create failed: ${ws.status}`);
  const workspaceId = ws.body.data.id;
  const inviteCode = ws.body.data.inviteCode;

  const joined = await api("POST", "/api/workspaces/join", {
    token: bob.token,
    body: { inviteCode },
  });
  if (joined.status !== 200) throw new Error(`bob join failed: ${joined.status}`);

  const detail = await api("GET", `/api/workspaces/${workspaceId}`, {
    token: alice.token,
  });
  const channelId = detail.body.data.channels[0].id;

  // A private channel Bob is deliberately NOT a member of.
  const priv = await api("POST", `/api/workspaces/${workspaceId}/channels`, {
    token: alice.token,
    body: { name: `secret-${RUN}`, isPrivate: true },
  });
  const privateChannelId = priv.status === 201 ? priv.body.data.id : null;

  console.log(`   workspace=${workspaceId}`);
  console.log(`   channel=${channelId}`);
  console.log(`   private=${privateChannelId ?? "n/a"}\n`);

  // ---- 1. Authenticated handshake ----
  const aliceSocket = connect(alice.token);
  const bobSocket = connect(bob.token);

  await expectConnected("Alice's socket connects", aliceSocket);
  await expectConnected("Bob's socket connects", bobSocket);

  // ---- 2. Handshake rejects a bad token ----
  const badSocket = io(BASE_URL, {
    auth: { token: "not-a-real-jwt" },
    transports: ["websocket"],
    reconnection: false,
  });
  sockets.push(badSocket);
  await expectEvent(
    "Handshake rejects an invalid token",
    badSocket,
    "connect_error",
    () => true,
    (e) => ` — ${e.message}`
  );

  // ---- 3. Presence: joining the workspace broadcasts online users ----
  const presence = waitFor(
    aliceSocket,
    "users:online",
    (users) => Array.isArray(users) && users.includes(bob.user.id)
  );
  aliceSocket.emit("join:workspace", workspaceId);
  bobSocket.emit("join:workspace", workspaceId);
  try {
    const users = await presence;
    record(true, "Presence reports both users online", ` — ${users.length} online`);
  } catch (err) {
    record(false, "Presence reports both users online", ` — ${err.message}`);
  }

  // ---- 4. Both join the public channel ----
  aliceSocket.emit("join:channel", channelId);
  bobSocket.emit("join:channel", channelId);
  // The server access-checks the join; give it a beat to place both in the room.
  await sleep(400);

  // ---- 5. Message fan-out: Bob must receive what Alice sends ----
  const content = `hello from the smoke test (${RUN})`;
  const bobReceives = waitFor(bobSocket, "message:new", (m) => m?.content === content);
  aliceSocket.emit("message:send", { channelId, content });
  const delivered = await bobReceives.catch((e) => ({ error: e.message }));
  expect(
    delivered && !delivered.error,
    "Bob receives Alice's message",
    delivered?.error ? ` — ${delivered.error}` : ` — from ${delivered?.user?.username}`
  );

  // ---- 6. The message was persisted, not just relayed ----
  const history = await api("GET", `/api/channels/${channelId}/messages`, {
    token: bob.token,
  });
  expect(
    history.body.data?.messages?.some((m) => m.content === content),
    "Message was persisted to PostgreSQL",
    ` — ${history.body.data?.messages?.length} in history`
  );

  // ---- 7. Typing indicators reach the room but not the sender ----
  const bobSeesTyping = waitFor(
    bobSocket,
    "typing:start",
    (d) => d?.userId === alice.user.id
  );
  aliceSocket.emit("typing:start", channelId);
  try {
    const t = await bobSeesTyping;
    record(true, "Bob sees Alice typing", ` — ${t.username}`);
  } catch (err) {
    record(false, "Bob sees Alice typing", ` — ${err.message}`);
  }

  const bobSeesStop = waitFor(
    bobSocket,
    "typing:stop",
    (d) => d?.userId === alice.user.id
  );
  aliceSocket.emit("typing:stop", channelId);
  try {
    await bobSeesStop;
    record(true, "Bob sees Alice stop typing");
  } catch (err) {
    record(false, "Bob sees Alice stop typing", ` — ${err.message}`);
  }

  // ---- 8. Typing in a room you never joined is dropped ----
  if (privateChannelId) {
    bobSocket.emit("typing:start", privateChannelId);
    await expectNoEvent(
      "Typing in an unjoined channel is dropped",
      aliceSocket,
      "typing:start"
    );
  }

  // ---- 9. Access control: a non-member cannot join the channel ----
  const strangerSocket = connect(stranger.token);
  await expectConnected("Stranger's socket connects", strangerSocket);
  const denied = waitFor(strangerSocket, "error");
  strangerSocket.emit("join:channel", channelId);
  try {
    const e = await denied;
    record(true, "Non-member is denied join:channel", ` — "${e.message}"`);
  } catch (err) {
    record(false, "Non-member is denied join:channel", ` — ${err.message}`);
  }

  // ---- 10. Access control: a non-member cannot send to the channel ----
  const sendDenied = waitFor(strangerSocket, "error");
  strangerSocket.emit("message:send", { channelId, content: "let me in" });
  try {
    const e = await sendDenied;
    record(true, "Non-member is denied message:send", ` — "${e.message}"`);
  } catch (err) {
    record(false, "Non-member is denied message:send", ` — ${err.message}`);
  }

  // ---- 11. Empty content is rejected ----
  const emptyDenied = waitFor(aliceSocket, "error");
  aliceSocket.emit("message:send", { channelId, content: "   " });
  try {
    const e = await emptyDenied;
    record(true, "Blank message content is rejected", ` — "${e.message}"`);
  } catch (err) {
    record(false, "Blank message content is rejected", ` — ${err.message}`);
  }

  // ---- 12. Presence updates on disconnect ----
  const bobLeaves = waitFor(
    aliceSocket,
    "users:online",
    (users) => Array.isArray(users) && !users.includes(bob.user.id)
  );
  bobSocket.disconnect();
  try {
    await bobLeaves;
    record(true, "Presence drops Bob after disconnect");
  } catch (err) {
    record(false, "Presence drops Bob after disconnect", ` — ${err.message}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanup() {
  for (const s of sockets) {
    try {
      s.removeAllListeners();
      s.disconnect();
      s.close?.();
    } catch {
      /* already gone */
    }
  }
}

main()
  .then(() => {
    console.log("");
    if (failures.length) {
      console.error(`❌ ${failures.length} of ${step} checks failed:`);
      for (const f of failures) console.error(`   • ${f}`);
      process.exitCode = 1;
    } else {
      console.log(`✅ All ${step} checks passed.`);
    }
  })
  .catch((err) => {
    console.error(`\n❌ Socket test aborted: ${err.message}`);
    console.error(`   Is the server running at ${BASE_URL}?`);
    process.exitCode = 1;
  })
  .finally(() => {
    cleanup();
    // Socket.IO keeps the event loop alive briefly after disconnect.
    setTimeout(() => process.exit(process.exitCode ?? 0), 300);
  });
