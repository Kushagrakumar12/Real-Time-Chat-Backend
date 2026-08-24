// ============================================
// ONLINE USERS SERVICE — Presence tracking via Redis
// ============================================
// WHY REDIS?
// With multiple server instances behind a load balancer, each server only
// knows its OWN sockets. Storing presence in Redis (shared) lets every server
// compute the COMPLETE online list.
//
// WHY REFERENCE COUNTING (not a plain SET)?
// A user can have several tabs/devices open at once, each a separate socket.
// A naive SET would mark the user offline the moment ANY tab closes. Instead
// we keep a per-user connection COUNT in a Redis hash:
//   Key:   "online:workspace:{workspaceId}"   (a hash)
//   Field: userId  →  Value: number of active connections
// A user is "online" while their count > 0. When it hits 0 we drop the field.
//
// A TTL on the key is a safety net: if a server crashes without cleaning up,
// stale presence expires instead of lingering forever.

import { redisClient } from "../lib/redis";

const ONLINE_KEY_PREFIX = "online:workspace:";
const PRESENCE_TTL_SECONDS = 60 * 60 * 24; // 24h safety net

function key(workspaceId: string): string {
  return `${ONLINE_KEY_PREFIX}${workspaceId}`;
}

/**
 * Register one active connection for a user in a workspace.
 */
export async function addPresence(workspaceId: string, userId: string): Promise<void> {
  const k = key(workspaceId);
  await redisClient.hIncrBy(k, userId, 1);
  await redisClient.expire(k, PRESENCE_TTL_SECONDS);
}

/**
 * Remove one active connection for a user in a workspace.
 * When the user's connection count reaches zero, they are removed entirely.
 */
export async function removePresence(
  workspaceId: string,
  userId: string
): Promise<void> {
  const k = key(workspaceId);
  const remaining = await redisClient.hIncrBy(k, userId, -1);
  if (remaining <= 0) {
    await redisClient.hDel(k, userId);
  }
  await redisClient.expire(k, PRESENCE_TTL_SECONDS);
}

/**
 * Get all online user IDs in a workspace (those with an active connection).
 */
export async function getOnlineUsers(workspaceId: string): Promise<string[]> {
  return redisClient.hKeys(key(workspaceId));
}

/**
 * Check if a specific user is currently online in a workspace.
 */
export async function isUserOnline(
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const count = await redisClient.hGet(key(workspaceId), userId);
  return count !== undefined && count !== null && Number(count) > 0;
}

/**
 * Remove one connection from EACH of the given workspaces.
 * Called when a socket disconnects (it may have joined several workspaces).
 */
export async function removePresenceFromWorkspaces(
  userId: string,
  workspaceIds: string[]
): Promise<void> {
  await Promise.all(workspaceIds.map((wsId) => removePresence(wsId, userId)));
}
