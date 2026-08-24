// ============================================
// MESSAGE CONTROLLER — REST API for message history
// ============================================
// While real-time messages go through WebSockets,
// we also need REST endpoints to:
// 1. Fetch message history (when user opens a channel)
// 2. Search messages
// 3. Delete messages
//
// PAGINATION:
// We use cursor-based pagination (not offset-based).
// Why? Offset pagination breaks when new messages are added.
// Cursor pagination says "give me 50 messages before THIS message"
// which is stable even as new data arrives.
//
// INTERVIEW TIP:
// "We use cursor-based pagination for messages because offset-based
// pagination gives inconsistent results when data is being actively
// inserted, which is common in a real-time chat application."

import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { catchAsync, sendSuccess } from "../utils/helpers";
import { ForbiddenError } from "../utils/errors";
import { assertChannelAccess, visibleChannelWhere } from "../services/channel.service";

// ---- GET MESSAGES (with cursor pagination) ----
export const getMessages = catchAsync(async (req: Request, res: Response) => {
  const { channelId } = req.params as { channelId: string };
  const userId = req.user!.id;
  const { cursor, limit = "50" } = req.query;

  // Enforces channel exists + workspace membership + private-channel access.
  await assertChannelAccess(userId, channelId);

  const take = Math.min(parseInt(limit as string, 10) || 50, 100); // Max 100 messages

  // Build the query
  const messages = await prisma.message.findMany({
    where: { channelId },
    take: take + 1, // Fetch one extra to know if there are more
    ...(cursor
      ? {
          cursor: { id: cursor as string },
          skip: 1, // Skip the cursor message itself
        }
      : {}),
    orderBy: { createdAt: "desc" }, // Newest first
    include: {
      user: {
        select: { id: true, username: true, avatarUrl: true },
      },
    },
  });

  // Check if there are more messages
  const hasMore = messages.length > take;
  const resultMessages = hasMore ? messages.slice(0, take) : messages;
  const nextCursor = hasMore ? resultMessages[resultMessages.length - 1].id : null;

  sendSuccess(res, {
    messages: resultMessages,
    nextCursor,
    hasMore,
  });
});

// ---- SEARCH MESSAGES ----
export const searchMessages = catchAsync(async (req: Request, res: Response) => {
  const { workspaceId } = req.params as { workspaceId: string };
  const userId = req.user!.id;
  const { q, limit = "20" } = req.query;

  // Verify membership
  const membership = await prisma.workspaceMember.findUnique({
    where: {
      userId_workspaceId: { userId, workspaceId },
    },
  });

  if (!membership) {
    throw new ForbiddenError("You are not a member of this workspace");
  }

  if (!q || typeof q !== "string") {
    sendSuccess(res, []);
    return;
  }

  const messages = await prisma.message.findMany({
    where: {
      // Only search channels the user is allowed to see (public + their private).
      channel: { workspaceId, ...visibleChannelWhere(userId) },
      content: {
        contains: q,
        mode: "insensitive", // Case-insensitive search
      },
    },
    take: Math.min(parseInt(limit as string, 10), 50),
    orderBy: { createdAt: "desc" },
    include: {
      user: {
        select: { id: true, username: true, avatarUrl: true },
      },
      channel: {
        select: { id: true, name: true },
      },
    },
  });

  sendSuccess(res, messages);
});
