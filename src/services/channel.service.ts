// ============================================
// CHANNEL ACCESS SERVICE — Authorization for channels
// ============================================
// Access rules (Slack-like):
//   • You must be a member of the channel's WORKSPACE to touch anything in it.
//   • PUBLIC channels are readable/postable by any workspace member.
//   • PRIVATE channels additionally require a ChannelMember row.
//
// Both the REST controllers and the WebSocket handler funnel through here so
// the rules can never drift apart. We return a discriminated result instead of
// throwing, because the socket layer reports errors as events rather than
// exceptions. Controllers can use `assertChannelAccess` for throw-style flow.

import { prisma } from "../lib/prisma";
import { AppError } from "../utils/errors";

export interface ChannelInfo {
  id: string;
  workspaceId: string;
  isPrivate: boolean;
}

export type ChannelAccessResult =
  | { ok: true; channel: ChannelInfo }
  | { ok: false; status: 403 | 404; message: string };

/**
 * Resolve whether `userId` may access `channelId`.
 * Never throws — returns a discriminated result.
 */
export async function getChannelAccess(
  userId: string,
  channelId: string
): Promise<ChannelAccessResult> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true, workspaceId: true, isPrivate: true },
  });

  if (!channel) {
    return { ok: false, status: 404, message: "Channel not found" };
  }

  // Must belong to the workspace.
  const workspaceMembership = await prisma.workspaceMember.findUnique({
    where: {
      userId_workspaceId: { userId, workspaceId: channel.workspaceId },
    },
    select: { id: true },
  });

  if (!workspaceMembership) {
    return {
      ok: false,
      status: 403,
      message: "You are not a member of this workspace",
    };
  }

  // Private channels require explicit channel membership.
  if (channel.isPrivate) {
    const channelMembership = await prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { id: true },
    });

    if (!channelMembership) {
      return {
        ok: false,
        status: 403,
        message: "You do not have access to this private channel",
      };
    }
  }

  return { ok: true, channel };
}

/**
 * Throw-style variant for REST controllers.
 * Throws an AppError (mapped to the right HTTP status) when access is denied.
 */
export async function assertChannelAccess(
  userId: string,
  channelId: string
): Promise<ChannelInfo> {
  const result = await getChannelAccess(userId, channelId);
  if (!result.ok) {
    throw new AppError(result.message, result.status);
  }
  return result.channel;
}

/**
 * Prisma `where` fragment that matches only channels a user is allowed to see
 * within a workspace: all public channels + private ones they belong to.
 */
export function visibleChannelWhere(userId: string) {
  return {
    OR: [{ isPrivate: false }, { members: { some: { userId } } }],
  };
}
