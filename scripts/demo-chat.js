// ============================================
// DEMO CHAT CLIENT — a real chat session in your terminal
// ============================================
// Usage:
//   node scripts/demo-chat.js <username>                  (creates a workspace)
//   node scripts/demo-chat.js <username> <inviteCode>     (joins that workspace)
//
//   BASE_URL=http://localhost:3001 node scripts/demo-chat.js carol <code>
//   (point a client at a SECOND server instance to prove cross-instance fan-out)
//
// WHY THIS EXISTS
// ---------------
// This backend has no user interface, so "does the realtime part work?" is hard
// to *see*. scripts/socket-test.js proves it automatically, but a green checklist
// is not the same as watching your own words appear in another window.
//
// So this is the demo: open two terminals, run this in both, and type. The first
// terminal prints an invite code; the second one uses it. You get message
// fan-out, typing indicators, presence and persisted history in one place.
//
// It is a *demo*, not part of the server: identities are predictable
// (<name>@demo.local with a fixed password) so you can re-run it and keep the
// same user. Never point it at anything but a local stack.

const readline = require("readline");
const { io } = require("socket.io-client");

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const NAME = process.argv[2];
const INVITE_CODE = process.argv[3];
const PASSWORD = "demo-password-123";

// Colors, so two terminals side by side are readable at a glance.
const C = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
};

function usage() {
  console.log(`
${C.bold}Demo chat client${C.reset}

  Terminal 1:  node scripts/demo-chat.js alice
               → prints an invite code

  Terminal 2:  node scripts/demo-chat.js bob <inviteCode>

  Then type in either window and watch it land in the other.

  Options:
    BASE_URL   server to connect to (default http://localhost:3000)

  Commands once you are in:
    /who       list who is online
    /history   re-print recent messages
    /quit      leave
`);
}

if (!NAME || NAME.startsWith("-")) {
  usage();
  process.exit(1);
}
if (!/^[a-zA-Z0-9_.-]{3,30}$/.test(NAME)) {
  console.error(
    `${C.red}Invalid username "${NAME}".${C.reset} Use 3-30 of: letters, numbers, . _ -`
  );
  process.exit(1);
}

// ---- Tiny REST helper ----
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
      "rate limited (429). The auth limiter allows AUTH_RATE_LIMIT_MAX_REQUESTS " +
        "per window per IP. Wait it out, raise the limit, or clear the counters:\n" +
        "  docker exec chat_redis redis-cli --scan --pattern 'rl:auth:*' | " +
        "xargs -r docker exec -i chat_redis redis-cli del"
    );
  }
  return { status: res.status, body: parsed };
}

/** Register, or log in if this demo user already exists from a previous run. */
async function authenticate() {
  const email = `${NAME.toLowerCase()}@demo.local`;

  const reg = await api("POST", "/api/auth/register", {
    body: { email, username: NAME, password: PASSWORD },
  });
  if (reg.status === 201) {
    return { ...reg.body.data, isNew: true };
  }

  // 409 = the username or email is taken, which on a re-run means "it's us".
  if (reg.status === 409) {
    const login = await api("POST", "/api/auth/login", {
      body: { email, password: PASSWORD },
    });
    if (login.status === 200) return { ...login.body.data, isNew: false };
    throw new Error(
      `"${NAME}" already exists but the demo password did not work ` +
        `(${login.status}). Pick a different name.`
    );
  }

  throw new Error(`register failed: ${reg.status} ${JSON.stringify(reg.body)}`);
}

/** Create a workspace, or join the one the invite code points at. */
async function resolveWorkspace(token) {
  if (!INVITE_CODE) {
    const created = await api("POST", "/api/workspaces", {
      token,
      body: { name: `${NAME}'s demo workspace` },
    });
    if (created.status !== 201) {
      throw new Error(`workspace create failed: ${created.status}`);
    }
    return { id: created.body.data.id, inviteCode: created.body.data.inviteCode };
  }

  const joined = await api("POST", "/api/workspaces/join", {
    token,
    body: { inviteCode: INVITE_CODE },
  });
  if (joined.status === 200) {
    return { id: joined.body.data.workspace.id, inviteCode: INVITE_CODE };
  }

  // Already a member (a re-run): find it in our own workspace list instead.
  const mine = await api("GET", "/api/workspaces", { token });
  const match = (mine.body.data || []).find((w) => w.inviteCode === INVITE_CODE);
  if (match) return { id: match.id, inviteCode: INVITE_CODE };

  throw new Error(
    `could not join with that invite code: ${joined.status} ` +
      JSON.stringify(joined.body)
  );
}

const stamp = (iso) => new Date(iso).toTimeString().slice(0, 5);

function printMessage(msg, myUserId) {
  const mine = msg.user?.id === myUserId;
  const who = mine ? "you" : msg.user?.username || "someone";
  const color = mine ? C.green : C.cyan;
  console.log(
    `${C.dim}${stamp(msg.createdAt)}${C.reset} ${color}${who}${C.reset}: ${msg.content}`
  );
}

async function main() {
  console.log(`${C.dim}connecting to ${BASE_URL}...${C.reset}`);

  const { token, user } = await authenticate();
  const workspace = await resolveWorkspace(token);

  // Every workspace is created with a #general channel; use it.
  const detail = await api("GET", `/api/workspaces/${workspace.id}`, { token });
  if (detail.status !== 200) {
    throw new Error(`could not read workspace: ${detail.status}`);
  }
  const channel =
    detail.body.data.channels.find((ch) => ch.name === "general") ||
    detail.body.data.channels[0];
  if (!channel) throw new Error("this workspace has no channels");

  console.log(`
${C.bold}Signed in as ${C.green}${user.username}${C.reset}
${C.bold}Workspace${C.reset} ${detail.body.data.name}
${C.bold}Channel${C.reset}   #${channel.name}`);

  if (!INVITE_CODE) {
    console.log(`
${C.yellow}${C.bold}Invite code:${C.reset} ${C.yellow}${workspace.inviteCode}${C.reset}
${C.dim}Open a second terminal and run:
  node scripts/demo-chat.js bob ${workspace.inviteCode}${C.reset}`);
  }

  // ---- Recent history, straight from PostgreSQL over REST ----
  async function printHistory() {
    const hist = await api("GET", `/api/channels/${channel.id}/messages?limit=15`, {
      token,
    });
    const msgs = (hist.body.data?.messages || []).slice().reverse(); // oldest first
    if (!msgs.length) {
      console.log(`\n${C.dim}— no messages yet —${C.reset}\n`);
      return;
    }
    console.log(`\n${C.dim}— last ${msgs.length} message(s) —${C.reset}`);
    for (const m of msgs) printMessage(m, user.id);
    console.log("");
  }
  await printHistory();

  // ---- Terminal input ----
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: `${C.bold}> ${C.reset}`,
  });

  // ---- Realtime ----
  const socket = io(BASE_URL, { auth: { token }, transports: ["websocket"] });
  let onlineCount = 0;
  const typing = new Set();

  socket.on("connect", () => {
    console.log(`${C.dim}socket connected — type a message and hit enter${C.reset}\n`);
    socket.emit("join:workspace", workspace.id);
    socket.emit("join:channel", channel.id);
    rl.prompt();
  });

  socket.on("connect_error", (err) => {
    console.error(`${C.red}connection refused: ${err.message}${C.reset}`);
    process.exit(1);
  });

  socket.on("message:new", (msg) => {
    typing.delete(msg.user?.id);
    process.stdout.write("\r\x1b[K"); // clear the prompt line before printing
    printMessage(msg, user.id);
    rl.prompt(true);
  });

  socket.on("users:online", (users) => {
    const next = Array.isArray(users) ? users.length : 0;
    if (next !== onlineCount) {
      onlineCount = next;
      process.stdout.write("\r\x1b[K");
      console.log(`${C.magenta}● ${next} user(s) online${C.reset}`);
      rl.prompt(true);
    }
  });

  socket.on("typing:start", ({ userId, username }) => {
    if (typing.has(userId)) return;
    typing.add(userId);
    process.stdout.write("\r\x1b[K");
    console.log(`${C.dim}${username} is typing...${C.reset}`);
    rl.prompt(true);
  });

  socket.on("typing:stop", ({ userId }) => typing.delete(userId));

  socket.on("error", (err) => {
    process.stdout.write("\r\x1b[K");
    console.log(`${C.red}server: ${err.message}${C.reset}`);
    rl.prompt(true);
  });

  socket.on("disconnect", (reason) => {
    console.log(`${C.yellow}disconnected (${reason})${C.reset}`);
  });

  // ---- Terminal input ----
  // Typing indicators: announce on the first keystroke, then go quiet 1.5s after
  // the last one. This is exactly what a real client does — and it is why typing
  // events must be cheap, since they fire far more often than messages.
  let typingTimer = null;
  let announced = false;
  if (process.stdin.isTTY) {
    process.stdin.on("keypress", () => {
      if (!announced) {
        socket.emit("typing:start", channel.id);
        announced = true;
      }
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => {
        socket.emit("typing:stop", channel.id);
        announced = false;
      }, 1500);
    });
  }

  rl.on("line", async (line) => {
    const text = line.trim();

    if (!text) return rl.prompt();

    if (text === "/quit" || text === "/exit") return rl.close();

    if (text === "/who") {
      const members = await api(`GET`, `/api/workspaces/${workspace.id}/members`, {
        token,
      });
      const names = (members.body.data || []).map((m) => m.user.username);
      console.log(
        `${C.magenta}members:${C.reset} ${names.join(", ")} ` +
          `${C.dim}(${onlineCount} online right now)${C.reset}`
      );
      return rl.prompt();
    }

    if (text === "/history") {
      await printHistory();
      return rl.prompt();
    }

    if (text.startsWith("/")) {
      console.log(`${C.dim}unknown command. try /who, /history, /quit${C.reset}`);
      return rl.prompt();
    }

    // Send it. Note we do NOT print it locally: it comes back over the socket
    // once the server has written it to PostgreSQL, so what you see on screen
    // is proof it was persisted and broadcast — not just echoed.
    clearTimeout(typingTimer);
    if (announced) {
      socket.emit("typing:stop", channel.id);
      announced = false;
    }
    socket.emit("message:send", { channelId: channel.id, content: text });
    rl.prompt();
  });

  rl.on("close", () => {
    console.log(`\n${C.dim}bye${C.reset}`);
    socket.disconnect();
    setTimeout(() => process.exit(0), 200);
  });
}

main().catch((err) => {
  console.error(`\n${C.red}Demo could not start: ${err.message}${C.reset}`);
  console.error(
    `${C.dim}Is the server running at ${BASE_URL}?  docker compose ps${C.reset}`
  );
  process.exit(1);
});
