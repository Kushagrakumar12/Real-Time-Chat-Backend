// ============================================
// CHANNEL ROUTES
// ============================================

import { Router } from "express";
import {
  createChannel,
  getChannels,
  getChannel,
  deleteChannel,
  getChannelMembers,
  addChannelMember,
} from "../controllers/channel.controller";
import { authenticate } from "../middleware/auth";
import { cacheMiddleware } from "../middleware/cache";
import { validate } from "../middleware/validate";
import {
  createChannelSchema,
  addChannelMemberSchema,
} from "../validators/channel.validator";

const router = Router({ mergeParams: true });
// mergeParams: true allows us to access :workspaceId from parent router

// All channel routes require authentication
router.use(authenticate);

// POST /api/workspaces/:workspaceId/channels — Create channel
router.post("/", validate(createChannelSchema), createChannel);

// GET /api/workspaces/:workspaceId/channels — List channels (cached 30s, per-user)
router.get("/", cacheMiddleware(30), getChannels);

// GET /api/workspaces/:workspaceId/channels/:channelId — Get single channel
router.get("/:channelId", cacheMiddleware(30), getChannel);

// DELETE /api/workspaces/:workspaceId/channels/:channelId — Delete channel
router.delete("/:channelId", deleteChannel);

// GET /api/workspaces/:workspaceId/channels/:channelId/members — List members
router.get("/:channelId/members", getChannelMembers);

// POST /api/workspaces/:workspaceId/channels/:channelId/members — Add a member
router.post("/:channelId/members", validate(addChannelMemberSchema), addChannelMember);

export default router;
