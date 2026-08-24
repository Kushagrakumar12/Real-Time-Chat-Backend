// ============================================
// WORKSPACE ROUTES
// ============================================

import { Router } from "express";
import {
  createWorkspace,
  getMyWorkspaces,
  getWorkspace,
  joinWorkspace,
  getWorkspaceMembers,
} from "../controllers/workspace.controller";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validate";
import {
  createWorkspaceSchema,
  joinWorkspaceSchema,
} from "../validators/workspace.validator";

const router = Router();

// All workspace routes require authentication
router.use(authenticate);

// POST /api/workspaces — Create a new workspace
router.post("/", validate(createWorkspaceSchema), createWorkspace);

// GET /api/workspaces — Get all workspaces I'm a member of
router.get("/", getMyWorkspaces);

// POST /api/workspaces/join — Join via invite code
router.post("/join", validate(joinWorkspaceSchema), joinWorkspace);

// GET /api/workspaces/:workspaceId — Get single workspace details
router.get("/:workspaceId", getWorkspace);

// GET /api/workspaces/:workspaceId/members — Get workspace members
router.get("/:workspaceId/members", getWorkspaceMembers);

export default router;
