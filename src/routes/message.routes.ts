// ============================================
// MESSAGE ROUTES
// ============================================

import { Router } from "express";
import { getMessages, searchMessages } from "../controllers/message.controller";
import { authenticate } from "../middleware/auth";
import { cacheMiddleware } from "../middleware/cache";
import { validate } from "../middleware/validate";
import {
  getMessagesSchema,
  searchMessagesSchema,
} from "../validators/message.validator";

const router = Router({ mergeParams: true });

// All message routes require authentication
router.use(authenticate);

// GET /api/channels/:channelId/messages — Get message history (cached 10s)
// Short cache TTL because messages change frequently
router.get(
  "/:channelId/messages",
  validate(getMessagesSchema),
  cacheMiddleware(10),
  getMessages
);

// GET /api/workspaces/:workspaceId/messages/search?q=hello — Search messages
router.get(
  "/:workspaceId/messages/search",
  validate(searchMessagesSchema),
  searchMessages
);

export default router;
