// ============================================
// UNIT: Zod request validators
// ============================================
// Validators are the front line of input hardening — test the transforms
// (trim/lowercase/coerce/default) and the boundary rejections directly.
import { registerSchema, loginSchema } from "../../src/validators/auth.validator";
import { createWorkspaceSchema } from "../../src/validators/workspace.validator";
import { createChannelSchema } from "../../src/validators/channel.validator";
import {
  getMessagesSchema,
  searchMessagesSchema,
} from "../../src/validators/message.validator";

const VALID_UUID = "3f8b1e2a-1c4d-4b6e-8a2f-9d0c1e2f3a4b";

describe("registerSchema.body", () => {
  it("normalizes email (trim + lowercase) and username (trim)", () => {
    const parsed = registerSchema.body.parse({
      email: "  MixedCase@Example.COM ",
      username: "  alice  ",
      password: "secret123",
    });
    expect(parsed.email).toBe("mixedcase@example.com");
    expect(parsed.username).toBe("alice");
  });

  it("rejects an invalid email", () => {
    const r = registerSchema.body.safeParse({
      email: "not-an-email",
      username: "alice",
      password: "secret123",
    });
    expect(r.success).toBe(false);
  });

  it("rejects a too-short password", () => {
    const r = registerSchema.body.safeParse({
      email: "a@b.com",
      username: "alice",
      password: "123",
    });
    expect(r.success).toBe(false);
  });

  it("rejects a username with illegal characters", () => {
    const r = registerSchema.body.safeParse({
      email: "a@b.com",
      username: "bad name!",
      password: "secret123",
    });
    expect(r.success).toBe(false);
  });
});

describe("loginSchema.body", () => {
  it("accepts valid credentials", () => {
    expect(
      loginSchema.body.safeParse({ email: "a@b.com", password: "x" }).success
    ).toBe(true);
  });

  it("rejects a missing password", () => {
    expect(loginSchema.body.safeParse({ email: "a@b.com", password: "" }).success).toBe(
      false
    );
  });
});

describe("createWorkspaceSchema.body", () => {
  it("accepts a valid name and trims it", () => {
    expect(createWorkspaceSchema.body.parse({ name: "  Acme  " }).name).toBe("Acme");
  });

  it("rejects an empty name", () => {
    expect(createWorkspaceSchema.body.safeParse({ name: "   " }).success).toBe(false);
  });

  it("rejects a name over 80 characters", () => {
    expect(createWorkspaceSchema.body.safeParse({ name: "a".repeat(81) }).success).toBe(
      false
    );
  });
});

describe("createChannelSchema.body", () => {
  it("lowercases the channel name and defaults isPrivate to false", () => {
    const parsed = createChannelSchema.body.parse({ name: "General" });
    expect(parsed.name).toBe("general");
    expect(parsed.isPrivate).toBe(false);
  });

  it("rejects names with spaces or symbols", () => {
    expect(createChannelSchema.body.safeParse({ name: "my channel" }).success).toBe(
      false
    );
    expect(createChannelSchema.body.safeParse({ name: "chan#1" }).success).toBe(false);
  });

  it("accepts hyphens and underscores", () => {
    expect(createChannelSchema.body.parse({ name: "team_stand-up" }).name).toBe(
      "team_stand-up"
    );
  });
});

describe("getMessagesSchema", () => {
  it("requires a uuid channelId param", () => {
    expect(getMessagesSchema.params.safeParse({ channelId: "nope" }).success).toBe(
      false
    );
    expect(getMessagesSchema.params.safeParse({ channelId: VALID_UUID }).success).toBe(
      true
    );
  });

  it("coerces the limit query string to a bounded number", () => {
    const parsed = getMessagesSchema.query.parse({ limit: "25" });
    expect(parsed.limit).toBe(25);
    expect(getMessagesSchema.query.safeParse({ limit: "0" }).success).toBe(false);
    expect(getMessagesSchema.query.safeParse({ limit: "101" }).success).toBe(false);
  });

  it("allows an omitted cursor but rejects a non-uuid cursor", () => {
    expect(getMessagesSchema.query.safeParse({}).success).toBe(true);
    expect(getMessagesSchema.query.safeParse({ cursor: "abc" }).success).toBe(false);
  });
});

describe("searchMessagesSchema", () => {
  it("requires a uuid workspaceId and bounds the limit to 50", () => {
    expect(
      searchMessagesSchema.params.safeParse({ workspaceId: VALID_UUID }).success
    ).toBe(true);
    expect(searchMessagesSchema.query.safeParse({ limit: "51" }).success).toBe(false);
    expect(searchMessagesSchema.query.parse({ q: "  hi  " }).q).toBe("hi");
  });
});
