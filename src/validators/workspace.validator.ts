// ============================================
// WORKSPACE VALIDATORS
// ============================================
import { z } from "zod";

export const createWorkspaceSchema = {
  body: z.object({
    name: z
      .string()
      .trim()
      .min(1, "Workspace name is required")
      .max(80, "Workspace name must be at most 80 characters"),
    description: z
      .string()
      .trim()
      .max(500, "Description must be at most 500 characters")
      .optional(),
  }),
};

export const joinWorkspaceSchema = {
  body: z.object({
    inviteCode: z.string().trim().min(1, "Invite code is required"),
  }),
};
