// ============================================
// MESSAGE VALIDATORS
// ============================================
import { z } from "zod";

export const getMessagesSchema = {
  params: z.object({
    channelId: z.string().uuid("A valid channel id is required"),
  }),
  query: z.object({
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
};

export const searchMessagesSchema = {
  params: z.object({
    workspaceId: z.string().uuid("A valid workspace id is required"),
  }),
  query: z.object({
    q: z.string().trim().min(1).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  }),
};
