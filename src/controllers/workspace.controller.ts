// ============================================
// WORKSPACE CONTROLLER — CRUD operations for workspaces
// ============================================
// A workspace is the top-level container (like a Slack workspace).
// Users can create workspaces, invite others via invite codes,
// and manage members.

import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { catchAsync, sendSuccess } from "../utils/helpers";
import { BadRequestError, ForbiddenError, NotFoundError } from "../utils/errors";

// ---- CREATE WORKSPACE ----
// The creator automatically becomes an ADMIN
export const createWorkspace = catchAsync(async (req: Request, res: Response) => {
  const { name, description } = req.body;
  const userId = req.user!.id;

  if (!name) {
    throw new BadRequestError("Workspace name is required");
  }

  // Use a transaction to ensure BOTH operations succeed or BOTH fail
  // Transaction = "all or nothing" database operation
  const workspace = await prisma.$transaction(async (tx) => {
    // Step 1: Create the workspace
    const ws = await tx.workspace.create({
      data: {
        name,
        description,
      },
    });

    // Step 2: Add creator as ADMIN member
    await tx.workspaceMember.create({
      data: {
        userId,
        workspaceId: ws.id,
        role: "ADMIN",
      },
    });

    // Step 3: Create a default #general channel
    const general = await tx.channel.create({
      data: {
        name: "general",
        description: "General discussion",
        workspaceId: ws.id,
      },
    });

    // Step 4: Enroll the creator in the default channel
    await tx.channelMember.create({
      data: { channelId: general.id, userId },
    });

    return ws;
  });

  sendSuccess(res, workspace, 201);
});

// ---- GET ALL WORKSPACES (that the user is a member of) ----
export const getMyWorkspaces = catchAsync(async (req: Request, res: Response) => {
  const userId = req.user!.id;

  const workspaces = await prisma.workspace.findMany({
    where: {
      members: {
        some: { userId }, // Only workspaces where user is a member
      },
    },
    include: {
      _count: {
        select: {
          members: true,
          channels: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  sendSuccess(res, workspaces);
});

// ---- GET SINGLE WORKSPACE ----
export const getWorkspace = catchAsync(async (req: Request, res: Response) => {
  const { workspaceId } = req.params as { workspaceId: string };
  const userId = req.user!.id;

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    include: {
      channels: {
        orderBy: { createdAt: "asc" },
      },
      members: {
        include: {
          user: {
            select: { id: true, username: true, email: true, avatarUrl: true },
          },
        },
      },
    },
  });

  if (!workspace) {
    throw new NotFoundError("Workspace not found");
  }

  // Check if user is a member
  const isMember = workspace.members.some((m) => m.userId === userId);
  if (!isMember) {
    throw new ForbiddenError("You are not a member of this workspace");
  }

  sendSuccess(res, workspace);
});

// ---- JOIN WORKSPACE (via invite code) ----
export const joinWorkspace = catchAsync(async (req: Request, res: Response) => {
  const { inviteCode } = req.body;
  const userId = req.user!.id;

  if (!inviteCode) {
    throw new BadRequestError("Invite code is required");
  }

  const workspace = await prisma.workspace.findUnique({
    where: { inviteCode },
  });

  if (!workspace) {
    throw new NotFoundError("Invalid invite code");
  }

  // Check if already a member
  const existingMember = await prisma.workspaceMember.findUnique({
    where: {
      userId_workspaceId: {
        userId,
        workspaceId: workspace.id,
      },
    },
  });

  if (existingMember) {
    throw new BadRequestError("You are already a member of this workspace");
  }

  // Add user as MEMBER
  await prisma.workspaceMember.create({
    data: {
      userId,
      workspaceId: workspace.id,
      role: "MEMBER",
    },
  });

  sendSuccess(res, { message: "Joined workspace successfully", workspace });
});

// ---- GET WORKSPACE MEMBERS ----
export const getWorkspaceMembers = catchAsync(async (req: Request, res: Response) => {
  const { workspaceId } = req.params as { workspaceId: string };
  const userId = req.user!.id;

  // Verify user is a member
  const membership = await prisma.workspaceMember.findUnique({
    where: {
      userId_workspaceId: { userId, workspaceId },
    },
  });

  if (!membership) {
    throw new ForbiddenError("You are not a member of this workspace");
  }

  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId },
    include: {
      user: {
        select: { id: true, username: true, email: true, avatarUrl: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  sendSuccess(res, members);
});
