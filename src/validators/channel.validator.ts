// ============================================
// CHANNEL VALIDATORS
// ============================================
import { z } from "zod";

export const createChannelSchema = {
  body: z.object({
    name: z
      .string()
      .trim()
      .min(1, "Channel name is required")
      .max(80, "Channel name must be at most 80 characters")
      .regex(
        /^[a-zA-Z0-9_-]+$/,
        "Channel name may only contain letters, numbers, hyphens, and underscores"
      )
      // Slack-style: channel names are case-insensitive, store lowercase.
      .transform((s) => s.toLowerCase()),
    description: z
      .string()
      .trim()
      .max(500, "Description must be at most 500 characters")
      .optional(),
    isPrivate: z.boolean().optional().default(false),
  }),
};

export const addChannelMemberSchema = {
  body: z.object({
    userId: z.string().uuid("A valid user id is required"),
  }),
};
