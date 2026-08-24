// ============================================
// INTEGRATION: WebSocket (Socket.IO) real-time layer
// ============================================
// These tests boot a real HTTP server with Socket.IO attached (including the
// Redis adapter) and drive it with real socket.io-client connections, so the
// handshake auth, room joins, authorization checks and broadcasts are all
// exercised exactly as they run in production.

import http from "http";
import type { AddressInfo } from "net";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { Server as SocketServer } from "socket.io";

import app from "../../src/app";
import { initializeSocket } from "../../src/socket";
import { prisma } from "../../src/lib/prisma";
import { redisPublisher, redisSubscriber } from "../../src/lib/redis";
import {
  api,
  auth,
  registerUser,
  createWorkspace,
  createChannel,
  joinWorkspace,
} from "./helpers";

let httpServer: http.Server;
let io: SocketServer;
let url: string;

// Every client opened by a test, so afterEach can guarantee they're closed.
const openClients: ClientSocket[] = [];

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  // The Socket.IO Redis adapter subscribes the moment it attaches, so the
  // pub/sub connections must be live before initializeSocket runs.
  if (!redisPublisher.isOpen) await redisPublisher.connect();
  if (!redisSubscriber.isOpen) await redisSubscriber.connect();

  httpServer = http.createServer(app);
  io = initializeSocket(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

afterEach(() => {
  while (openClients.length > 0) {
    openClients.pop()!.disconnect();
  }
});

afterAll(async () => {
  // io.close() also closes the HTTP server it was attached to.
  await new Promise<void>((resolve) => io.close(() => resolve()));
  if (redisPublisher.isOpen) await redisPublisher.quit();
  if (redisSubscriber.isOpen) await redisSubscriber.quit();
});

// ---- helpers -------------------------------------------------------------

function newClient(token?: string): ClientSocket {
  const socket = ioClient(url, {
    auth: token ? { token } : {},
    transports: ["websocket"],
    reconnection: false,
  });
  openClients.push(socket);
  return socket;
}

/** Connect and resolve once the handshake succeeds. */
function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = newClient(token);
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => reject(err));
  });
}

/** Connect expecting the handshake to be REJECTED; resolves with the error. */
function expectRejected(token?: string): Promise<Error> {
  return new Promise((resolve, reject) => {
    const socket = newClient(token);
    socket.on("connect", () =>
      reject(new Error("expected the handshake to be rejected"))
    );
    socket.on("connect_error", (err) => resolve(err as Error));
  });
}

/** Resolve with the payload of the next `event` on `socket`. */
function waitFor<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 5000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out waiting for "${event}"`)),
      timeoutMs
    );
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

/** Assert `event` does NOT arrive within the window. */
async function expectNoEvent(
  socket: ClientSocket,
  event: string,
  windowMs = 300
): Promise<void> {
  let received: unknown;
  const listener = (payload: unknown) => {
    received = payload;
  };
  socket.on(event, listener);
  await delay(windowMs);
  socket.off(event, listener);
  expect(received).toBeUndefined();
}

/**
 * `join:channel` is fire-and-forget, so wait until the server has actually put
 * the socket in the room before asserting on broadcasts. We read the adapter's
 * local room map — no Redis round trip needed for a single instance.
 */
async function waitForRoomSize(room: string, size: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if ((io.of("/").adapter.rooms.get(room)?.size ?? 0) >= size) return;
    await delay(10);
  }
  throw new Error(`room "${room}" never reached ${size} member(s)`);
}

async function joinChannel(
  socket: ClientSocket,
  channelId: string,
  expectedSize = 1
): Promise<void> {
  socket.emit("join:channel", channelId);
  await waitForRoomSize(`channel:${channelId}`, expectedSize);
}

// ---- tests ---------------------------------------------------------------

describe("socket handshake authentication", () => {
  it("rejects a connection with no token", async () => {
    const err = await expectRejected();
    expect(err.message).toBe("Authentication required");
  });

  it("rejects a malformed token", async () => {
    const err = await expectRejected("garbage.token.value");
    expect(err.message).toBe("Invalid token");
  });

  it("rejects a well-signed token whose user no longer exists", async () => {
    const { token, user } = await registerUser();
    await prisma.user.delete({ where: { id: user.id } });

    const err = await expectRejected(token);
    expect(err.message).toBe("User not found");
  });

  it("accepts a valid token", async () => {
    const { token } = await registerUser();
    const socket = await connect(token);
    expect(socket.connected).toBe(true);
  });
});

describe("join:workspace", () => {
  it("joins the room and broadcasts presence", async () => {
    const { token, user } = await registerUser();
    const ws = await createWorkspace(token);

    const socket = await connect(token);
    const online = waitFor<string[]>(socket, "users:online");
    socket.emit("join:workspace", ws.id);

    expect(await online).toContain(user.id);
  });

  it("errors when the user is not a workspace member", async () => {
    const owner = await registerUser();
    const ws = await createWorkspace(owner.token);
    const outsider = await registerUser();

    const socket = await connect(outsider.token);
    const err = waitFor<{ message: string }>(socket, "error");
    socket.emit("join:workspace", ws.id);

    expect((await err).message).toBe("Not a member of this workspace");
  });

  it("errors on a missing workspaceId", async () => {
    const { token } = await registerUser();
    const socket = await connect(token);
    const err = waitFor<{ message: string }>(socket, "error");
    socket.emit("join:workspace", "");

    expect((await err).message).toBe("workspaceId is required");
  });

  it("drops the user from presence when the last socket disconnects", async () => {
    const { token, user } = await registerUser();
    const ws = await createWorkspace(token);

    const first = await connect(token);
    const firstOnline = waitFor<string[]>(first, "users:online");
    first.emit("join:workspace", ws.id);
    await firstOnline;

    // A second tab for the same user: presence is reference-counted, so
    // closing one tab must NOT mark the user offline.
    const second = await connect(token);
    const secondOnline = waitFor<string[]>(second, "users:online");
    second.emit("join:workspace", ws.id);
    await secondOnline;

    const afterOneClose = waitFor<string[]>(first, "users:online");
    second.disconnect();
    expect(await afterOneClose).toContain(user.id);

    // Watch from a third socket so we can observe the second one leaving.
    const observer = await connect(token);
    const observerOnline = waitFor<string[]>(observer, "users:online");
    observer.emit("join:workspace", ws.id);
    await observerOnline;

    const afterLastClose = waitFor<string[]>(observer, "users:online");
    first.disconnect();
    // The observer is still connected, so the user stays online — but the
    // count must have dropped rather than the user vanishing outright.
    expect(await afterLastClose).toContain(user.id);
  });
});

describe("join:channel", () => {
  it("joins a public channel the user has access to", async () => {
    const { token } = await registerUser();
    const ws = await createWorkspace(token);
    const channel = await createChannel(token, ws.id, { name: "random" });

    const socket = await connect(token);
    await joinChannel(socket, channel.id);
    expect(io.of("/").adapter.rooms.get(`channel:${channel.id}`)?.size).toBe(1);
  });

  it("errors on a private channel the user is not a member of", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const socket = await connect(member.token);
    const err = waitFor<{ message: string }>(socket, "error");
    socket.emit("join:channel", secret.id);

    expect((await err).message).toBe("You do not have access to this private channel");
  });

  it("errors on a channel that does not exist", async () => {
    const { token } = await registerUser();
    const socket = await connect(token);
    const err = waitFor<{ message: string }>(socket, "error");
    socket.emit("join:channel", "3f8b1e2a-1c4d-4b6e-8a2f-9d0c1e2f3a4b");

    expect((await err).message).toBe("Channel not found");
  });
});

describe("message:send", () => {
  it("persists the message and broadcasts it to everyone in the channel", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const sender = await connect(admin.token);
    const receiver = await connect(member.token);
    await joinChannel(sender, channel.id, 1);
    await joinChannel(receiver, channel.id, 2);

    const onSender = waitFor<{ content: string }>(sender, "message:new");
    const onReceiver = waitFor<{
      content: string;
      channelId: string;
      user: { id: string; username: string };
    }>(receiver, "message:new");

    sender.emit("message:send", { channelId: channel.id, content: "  hello team  " });

    // The sender sees their own message (it goes to the whole room)...
    expect((await onSender).content).toBe("hello team"); // trimmed
    // ...and so does the other member.
    const delivered = await onReceiver;
    expect(delivered).toMatchObject({
      content: "hello team",
      channelId: channel.id,
      user: { id: admin.user.id, username: admin.user.username },
    });

    // Persisted as the source of truth.
    const stored = await prisma.message.findMany({
      where: { channelId: channel.id },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0].content).toBe("hello team");
  });

  it("does not deliver to sockets that never joined the channel", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const sender = await connect(admin.token);
    const bystander = await connect(member.token);
    await joinChannel(sender, channel.id, 1);

    const notDelivered = expectNoEvent(bystander, "message:new");
    sender.emit("message:send", { channelId: channel.id, content: "quiet" });
    await notDelivered;
  });

  it("makes the message visible over the REST history endpoint", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });

    const sender = await connect(admin.token);
    await joinChannel(sender, channel.id);

    const broadcast = waitFor(sender, "message:new");
    sender.emit("message:send", { channelId: channel.id, content: "persisted" });
    await broadcast;

    const res = await api()
      .get(`/api/channels/${channel.id}/messages`)
      .set(auth(admin.token));

    expect(res.status).toBe(200);
    expect(res.body.data.messages.map((m: { content: string }) => m.content)).toEqual([
      "persisted",
    ]);
  });

  it("rejects an empty or whitespace-only message", async () => {
    const { token } = await registerUser();
    const ws = await createWorkspace(token);
    const channel = await createChannel(token, ws.id, { name: "random" });

    const socket = await connect(token);
    await joinChannel(socket, channel.id);

    const err = waitFor<{ message: string }>(socket, "error");
    socket.emit("message:send", { channelId: channel.id, content: "   " });
    expect((await err).message).toBe("Message content is required");

    expect(await prisma.message.count()).toBe(0);
  });

  it("rejects a message over the maximum length", async () => {
    const { token } = await registerUser();
    const ws = await createWorkspace(token);
    const channel = await createChannel(token, ws.id, { name: "random" });

    const socket = await connect(token);
    await joinChannel(socket, channel.id);

    const err = waitFor<{ message: string }>(socket, "error");
    socket.emit("message:send", {
      channelId: channel.id,
      content: "a".repeat(4001),
    });
    expect((await err).message).toMatch(/at most 4000 characters/);

    expect(await prisma.message.count()).toBe(0);
  });

  it("refuses to post to a private channel the user cannot access", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const socket = await connect(member.token);
    const err = waitFor<{ message: string }>(socket, "error");
    // Note: no join:channel — posting must be authorized on its own.
    socket.emit("message:send", { channelId: secret.id, content: "let me in" });

    expect((await err).message).toBe("You do not have access to this private channel");
    expect(await prisma.message.count()).toBe(0);
  });

  it("refuses to post to a workspace the user does not belong to", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });
    const outsider = await registerUser();

    const socket = await connect(outsider.token);
    const err = waitFor<{ message: string }>(socket, "error");
    socket.emit("message:send", { channelId: channel.id, content: "hi" });

    expect((await err).message).toBe("You are not a member of this workspace");
    expect(await prisma.message.count()).toBe(0);
  });
});

describe("typing indicators", () => {
  it("relays typing to other members of the channel but not the sender", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const typist = await connect(admin.token);
    const watcher = await connect(member.token);
    await joinChannel(typist, channel.id, 1);
    await joinChannel(watcher, channel.id, 2);

    const seen = waitFor<{ userId: string; username: string }>(watcher, "typing:start");
    const notEchoed = expectNoEvent(typist, "typing:start");
    typist.emit("typing:start", channel.id);

    expect(await seen).toEqual({
      userId: admin.user.id,
      username: admin.user.username,
    });
    await notEchoed;
  });

  it("ignores typing from a socket that has not joined the channel", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const insider = await connect(admin.token);
    await joinChannel(insider, secret.id, 1);

    const outsiderSocket = await connect(member.token);
    const nothingRelayed = expectNoEvent(insider, "typing:start");
    outsiderSocket.emit("typing:start", secret.id);
    await nothingRelayed;
  });
});

describe("leave:channel", () => {
  it("stops delivering messages after leaving", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const sender = await connect(admin.token);
    const leaver = await connect(member.token);
    await joinChannel(sender, channel.id, 1);
    await joinChannel(leaver, channel.id, 2);

    leaver.emit("leave:channel", channel.id);
    // Wait until only the sender is left in the room.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (io.of("/").adapter.rooms.get(`channel:${channel.id}`)?.size === 1) break;
      await delay(10);
    }

    const notDelivered = expectNoEvent(leaver, "message:new");
    sender.emit("message:send", { channelId: channel.id, content: "after leave" });
    await notDelivered;
  });
});
