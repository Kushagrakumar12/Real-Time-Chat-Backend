// ============================================
// SOCKET HANDLER — WebSocket real-time communication
// ============================================
// HORIZONTAL SCALING VIA THE SOCKET.IO REDIS ADAPTER
// --------------------------------------------------
// Run 2+ instances behind a load balancer and User A may connect to Server 1
// while User B connects to Server 2. A plain `io.to(room).emit(...)` only
// reaches sockets on the LOCAL instance — so B would never see A's message,
// typing indicator, or presence update.
//
// The official @socket.io/redis-adapter fixes this for EVERY broadcast: it
// relays room emits between instances over Redis pub/sub. This replaces the
// hand-rolled per-channel pub/sub we used before, and — crucially — also makes
// typing indicators and presence updates work across instances, not just chat
// messages. One mechanism, no drift.
//
// AUTH: A Socket.IO middleware runs before the connection is established. The
// client sends its JWT in the handshake; we verify it and attach the user.

import { Server as HttpServer } from "http";
import { Server as SocketServer, Socket } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import jwt from "jsonwebtoken";
import { config } from "../config";
import { prisma } from "../lib/prisma";
import { redisPublisher, redisSubscriber } from "../lib/redis";
import { logger } from "../lib/logger";
import { invalidateCache } from "../middleware/cache";
import { getChannelAccess } from "../services/channel.service";
import {
  addPresence,
  getOnlineUsers,
  removePresenceFromWorkspaces,
} from "../services/onlineUsers.service";

interface AuthedUser {
  id: string;
  username: string;
  email: string;
}

// Per-socket bookkeeping so we can clean up presence on disconnect.
interface SocketState {
  userId: string;
  username: string;
  workspaceIds: Set<string>;
}
const socketState = new Map<string, SocketState>();

interface JwtPayload {
  userId: string;
}

/**
 * Initialize Socket.IO on the HTTP server.
 * MUST be called AFTER Redis is connected (the adapter subscribes immediately).
 */
export function initializeSocket(httpServer: HttpServer): SocketServer {
  const io = new SocketServer(httpServer, {
    cors: {
      origin: config.corsOrigin,
      methods: ["GET", "POST"],
    },
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  // Cross-instance broadcasting. redisPublisher/redisSubscriber are dedicated
  // connections (a subscriber connection can't run normal commands).
  io.adapter(createAdapter(redisPublisher, redisSubscriber));

  // ---- AUTHENTICATION MIDDLEWARE ----
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;

      if (!token || typeof token !== "string") {
        return next(new Error("Authentication required"));
      }

      const decoded = jwt.verify(token, config.jwtSecret) as JwtPayload;

      const user = await prisma.user.findUnique({
        where: { id: decoded.userId },
        select: { id: true, username: true, email: true },
      });

      if (!user) {
        return next(new Error("User not found"));
      }

      socket.data.user = user as AuthedUser;
      next();
    } catch {
      next(new Error("Invalid token"));
    }
  });

  // ---- CONNECTION HANDLER ----
  io.on("connection", (socket: Socket) => {
    const user = socket.data.user as AuthedUser;
    logger.info({ userId: user.id, socketId: socket.id }, "socket connected");
    socketState.set(socket.id, {
      userId: user.id,
      username: user.username,
      workspaceIds: new Set(),
    });

    // ---- JOIN WORKSPACE ----
    socket.on("join:workspace", async (workspaceId: string) => {
      try {
        if (!workspaceId || typeof workspaceId !== "string") {
          socket.emit("error", { message: "workspaceId is required" });
          return;
        }

        const membership = await prisma.workspaceMember.findUnique({
          where: { userId_workspaceId: { userId: user.id, workspaceId } },
          select: { id: true },
        });

        if (!membership) {
          socket.emit("error", {
            message: "Not a member of this workspace",
          });
          return;
        }

        // With a cluster adapter, join() is async — await it so the broadcast
        // below can't run before this socket is actually in the room.
        await socket.join(`workspace:${workspaceId}`);

        // Only count this connection once per workspace for presence.
        const state = socketState.get(socket.id);
        if (state && !state.workspaceIds.has(workspaceId)) {
          state.workspaceIds.add(workspaceId);
          await addPresence(workspaceId, user.id);
        }

        const onlineUsers = await getOnlineUsers(workspaceId);
        io.to(`workspace:${workspaceId}`).emit("users:online", onlineUsers);

        logger.debug({ userId: user.id, workspaceId }, "joined workspace");
      } catch (err) {
        logger.error({ err, userId: user.id }, "join:workspace failed");
        socket.emit("error", { message: "Failed to join workspace" });
      }
    });

    // ---- JOIN CHANNEL ----
    socket.on("join:channel", async (channelId: string) => {
      try {
        if (!channelId || typeof channelId !== "string") {
          socket.emit("error", { message: "channelId is required" });
          return;
        }

        // Enforces channel existence + workspace membership + private access.
        const access = await getChannelAccess(user.id, channelId);
        if (!access.ok) {
          socket.emit("error", { message: access.message });
          return;
        }

        // Just join the room — the Redis adapter handles cross-instance fan-out.
        await socket.join(`channel:${channelId}`);
        logger.debug({ userId: user.id, channelId }, "joined channel");
      } catch (err) {
        logger.error({ err, userId: user.id }, "join:channel failed");
        socket.emit("error", { message: "Failed to join channel" });
      }
    });

    // ---- LEAVE CHANNEL ----
    socket.on("leave:channel", async (channelId: string) => {
      if (typeof channelId === "string") {
        await socket.leave(`channel:${channelId}`);
      }
    });

    // ---- SEND MESSAGE ----
    socket.on("message:send", async (data: { channelId: string; content: string }) => {
      try {
        const channelId = data?.channelId;
        const content = typeof data?.content === "string" ? data.content.trim() : "";

        if (!channelId || typeof channelId !== "string") {
          socket.emit("error", { message: "channelId is required" });
          return;
        }
        if (!content) {
          socket.emit("error", { message: "Message content is required" });
          return;
        }
        if (content.length > config.messageMaxLength) {
          socket.emit("error", {
            message: `Message must be at most ${config.messageMaxLength} characters`,
          });
          return;
        }

        // Authorization: workspace membership + private-channel access.
        const access = await getChannelAccess(user.id, channelId);
        if (!access.ok) {
          socket.emit("error", { message: access.message });
          return;
        }

        // Persist first (source of truth), then broadcast.
        const message = await prisma.message.create({
          data: { content, channelId, userId: user.id },
          include: {
            user: { select: { id: true, username: true, avatarUrl: true } },
          },
        });

        // Broadcast to everyone in the channel across ALL instances.
        io.to(`channel:${channelId}`).emit("message:new", message);

        // Invalidate cached message history for this channel (all users).
        await invalidateCache(`cache:*/channels/${channelId}/messages*`);
      } catch (err) {
        logger.error({ err, userId: user.id }, "message:send failed");
        socket.emit("error", { message: "Failed to send message" });
      }
    });

    // ---- TYPING INDICATORS ----
    // Relayed only if the socket has actually joined the channel room. That join
    // was already access-checked, so this keeps a user from injecting typing
    // noise into a private channel they aren't in — without a DB hit per
    // keystroke, which is what makes typing indicators cheap in the first place.
    const inChannel = (channelId: unknown): channelId is string =>
      typeof channelId === "string" && socket.rooms.has(`channel:${channelId}`);

    socket.on("typing:start", (channelId: string) => {
      if (!inChannel(channelId)) return;
      socket.to(`channel:${channelId}`).emit("typing:start", {
        userId: user.id,
        username: user.username,
      });
    });

    socket.on("typing:stop", (channelId: string) => {
      if (!inChannel(channelId)) return;
      socket.to(`channel:${channelId}`).emit("typing:stop", {
        userId: user.id,
      });
    });

    // ---- DISCONNECT ----
    socket.on("disconnect", async () => {
      try {
        const state = socketState.get(socket.id);
        if (state) {
          const workspaceIds = [...state.workspaceIds];
          await removePresenceFromWorkspaces(state.userId, workspaceIds);

          // Broadcast the updated presence for each workspace this socket was in.
          for (const wsId of workspaceIds) {
            const onlineUsers = await getOnlineUsers(wsId);
            io.to(`workspace:${wsId}`).emit("users:online", onlineUsers);
          }
          socketState.delete(socket.id);
        }
        logger.info({ userId: user.id, socketId: socket.id }, "socket disconnected");
      } catch (err) {
        logger.error({ err, userId: user.id }, "disconnect cleanup failed");
      }
    });
  });

  return io;
}
