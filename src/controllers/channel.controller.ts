// ============================================
// CHANNEL CONTROLLER — CRUD for channels within a workspace
// ============================================

import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { catchAsync, sendSuccess } from "../utils/helpers";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../utils/errors";
import { assertChannelAccess, visibleChannelWhere } from "../services/channel.service";
import { invalidateCache } from "../middleware/cache";

// The channel list is cached per-user (see cacheMiddleware). Any change to the
// set of channels in a workspace makes every member's cached list stale, so we
// drop all of them. `*` in the user-id position matches every cached user.
function channelListCacheKeys(workspaceId: string, userId = "*"): string {
  return `cache:${userId}:/api/workspaces/${workspaceId}/channels*`;
}

// Helper: verify user is a workspace member, returning the membership row.
async function verifyMembership(userId: string, workspaceId: string) {
  const membership = await prisma.workspaceMember.findUnique({
    where: {
      userId_workspaceId: { userId, workspaceId },
    },
  });
  if (!membership) {
    throw new ForbiddenError("You are not a member of this workspace");
  }
  return membership;
}

// ---- CREATE CHANNEL ----
export const createChannel = catchAsync(async (req: Request, res: Response) => {
  const { workspaceId } = req.params as { workspaceId: string };
  const { name, description, isPrivate } = req.body;
  const userId = req.user!.id;

  // Verify membership
  const membership = await verifyMembership(userId, workspaceId);

  // Only admins can create private channels
  if (isPrivate && membership.role !== "ADMIN") {
    throw new ForbiddenError("Only admins can create private channels");
  }

  // Check if channel name already exists in this workspace
  const existing = await prisma.channel.findUnique({
    where: {
      workspaceId_name: { workspaceId, name },
    },
  });

  if (existing) {
    throw new ConflictError("Channel name already exists in this workspace");
  }

  // Create the channel AND enroll the creator as a member atomically.
  const channel = await prisma.$transaction(async (tx) => {
    const created = await tx.channel.create({
      data: {
        name,
        description,
        isPrivate: Boolean(isPrivate),
        workspaceId,
      },
    });

    await tx.channelMember.create({
      data: { channelId: created.id, userId },
    });

    return created;
  });

  // A new channel changes what every member's channel list should contain.
  await invalidateCache(channelListCacheKeys(workspaceId));

  sendSuccess(res, channel, 201);
});

// ---- GET ALL CHANNELS in a workspace ----
// Returns public channels + private channels the user belongs to.
export const getChannels = catchAsync(async (req: Request, res: Response) => {
  const { workspaceId } = req.params as { workspaceId: string };
  const userId = req.user!.id;

  await verifyMembership(userId, workspaceId);

  const channels = await prisma.channel.findMany({
    where: { workspaceId, ...visibleChannelWhere(userId) },
    include: {
      _count: {
        select: { messages: true, members: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  sendSuccess(res, channels);
});

// ---- GET SINGLE CHANNEL ----
export const getChannel = catchAsync(async (req: Request, res: Response) => {
  const { channelId } = req.params as { channelId: string };
  const userId = req.user!.id;

  // Enforces workspace membership + private-channel access.
  await assertChannelAccess(userId, channelId);

  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    include: {
      _count: {
        select: { messages: true, members: true },
      },
    },
  });

  if (!channel) {
    throw new NotFoundError("Channel not found");
  }

  sendSuccess(res, channel);
});

// ---- DELETE CHANNEL (admin only) ----
export const deleteChannel = catchAsync(async (req: Request, res: Response) => {
  const { workspaceId, channelId } = req.params as {
    workspaceId: string;
    channelId: string;
  };
  const userId = req.user!.id;

  const membership = await verifyMembership(userId, workspaceId);

  if (membership.role !== "ADMIN") {
    throw new ForbiddenError("Only admins can delete channels");
  }

  const channel = await prisma.channel.findFirst({
    where: { id: channelId, workspaceId },
  });

  if (!channel) {
    throw new NotFoundError("Channel not found");
  }

  if (channel.name === "general") {
    throw new BadRequestError("Cannot delete the #general channel");
  }

  await prisma.channel.delete({
    where: { id: channelId },
  });

  await invalidateCache(channelListCacheKeys(workspaceId));

  sendSuccess(res, { message: "Channel deleted" });
});

// ---- GET CHANNEL MEMBERS ----
export const getChannelMembers = catchAsync(async (req: Request, res: Response) => {
  const { channelId } = req.params as { channelId: string };
  const userId = req.user!.id;

  await assertChannelAccess(userId, channelId);

  const members = await prisma.channelMember.findMany({
    where: { channelId },
    include: {
      user: {
        select: { id: true, username: true, email: true, avatarUrl: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  sendSuccess(res, members);
});

// ---- ADD CHANNEL MEMBER ----
// Adds a workspace member to a (typically private) channel.
// Caller must already have access to the channel; target must be in the workspace.
export const addChannelMember = catchAsync(async (req: Request, res: Response) => {
  const { channelId } = req.params as { channelId: string };
  const { userId: targetUserId } = req.body as { userId: string };
  const requesterId = req.user!.id;

  // Requester must be able to access the channel.
  const channel = await assertChannelAccess(requesterId, channelId);

  // Target must be a member of the workspace.
  const targetWorkspaceMembership = await prisma.workspaceMember.findUnique({
    where: {
      userId_workspaceId: {
        userId: targetUserId,
        workspaceId: channel.workspaceId,
      },
    },
    select: { id: true },
  });

  if (!targetWorkspaceMembership) {
    throw new BadRequestError(
      "User must be a member of the workspace before joining a channel"
    );
  }

  // Already a member?
  const existing = await prisma.channelMember.findUnique({
    where: { channelId_userId: { channelId, userId: targetUserId } },
    select: { id: true },
  });

  if (existing) {
    throw new ConflictError("User is already a member of this channel");
  }

  const member = await prisma.channelMember.create({
    data: { channelId, userId: targetUserId },
    include: {
      user: {
        select: { id: true, username: true, email: true, avatarUrl: true },
      },
    },
  });

  // The target can now see this channel (it may have been private), so their
  // cached channel list is stale. Only theirs changed — leave the rest alone.
  await invalidateCache(channelListCacheKeys(channel.workspaceId, targetUserId));

  sendSuccess(res, member, 201);
});
