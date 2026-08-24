// ============================================
// INTEGRATION: message history, pagination, search
// ============================================
// Messages are written by the socket layer in production, so here we seed them
// directly through Prisma and exercise the REST read paths.

import { prisma } from "../../src/lib/prisma";
import {
  api,
  auth,
  registerUser,
  createWorkspace,
  joinWorkspace,
  createChannel,
} from "./helpers";

/**
 * Seed `count` messages, oldest first, with strictly increasing timestamps.
 * Distinct createdAt values matter: cursor pagination orders by createdAt, and
 * ties would make the page boundaries non-deterministic.
 */
async function seedMessages(
  channelId: string,
  userId: string,
  count: number,
  prefix = "msg"
): Promise<string[]> {
  const base = new Date("2026-01-01T00:00:00.000Z").getTime();
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const created = await prisma.message.create({
      data: {
        content: `${prefix} ${i + 1}`,
        channelId,
        userId,
        createdAt: new Date(base + i * 1000),
      },
      select: { id: true },
    });
    ids.push(created.id);
  }
  return ids;
}

/** Admin + workspace + public channel, the setup nearly every test needs. */
async function setupChannel() {
  const admin = await registerUser();
  const ws = await createWorkspace(admin.token);
  const channel = await createChannel(admin.token, ws.id, { name: "random" });
  return { admin, ws, channel };
}

describe("GET /api/channels/:channelId/messages", () => {
  it("returns newest-first history with the pagination envelope", async () => {
    const { admin, channel } = await setupChannel();
    await seedMessages(channel.id, admin.user.id, 3);

    const res = await api()
      .get(`/api/channels/${channel.id}/messages`)
      .set(auth(admin.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ nextCursor: null, hasMore: false });
    expect(res.body.data.messages.map((m: { content: string }) => m.content)).toEqual([
      "msg 3",
      "msg 2",
      "msg 1",
    ]);
  });

  it("includes the author but never their password", async () => {
    const { admin, channel } = await setupChannel();
    await seedMessages(channel.id, admin.user.id, 1);

    const res = await api()
      .get(`/api/channels/${channel.id}/messages`)
      .set(auth(admin.token));

    const [message] = res.body.data.messages;
    expect(message.user).toMatchObject({
      id: admin.user.id,
      username: admin.user.username,
    });
    expect(message.user).not.toHaveProperty("password");
    expect(message.user).not.toHaveProperty("email");
  });

  it("returns an empty page for a channel with no messages", async () => {
    const { admin, channel } = await setupChannel();

    const res = await api()
      .get(`/api/channels/${channel.id}/messages`)
      .set(auth(admin.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      messages: [],
      nextCursor: null,
      hasMore: false,
    });
  });

  it("walks the whole history with the cursor, without gaps or repeats", async () => {
    const { admin, channel } = await setupChannel();
    await seedMessages(channel.id, admin.user.id, 5);

    const page1 = await api()
      .get(`/api/channels/${channel.id}/messages?limit=2`)
      .set(auth(admin.token));
    expect(page1.status).toBe(200);
    expect(page1.body.data.hasMore).toBe(true);
    expect(page1.body.data.nextCursor).toEqual(expect.any(String));

    const page2 = await api()
      .get(
        `/api/channels/${channel.id}/messages?limit=2&cursor=${page1.body.data.nextCursor}`
      )
      .set(auth(admin.token));
    expect(page2.body.data.hasMore).toBe(true);

    const page3 = await api()
      .get(
        `/api/channels/${channel.id}/messages?limit=2&cursor=${page2.body.data.nextCursor}`
      )
      .set(auth(admin.token));
    expect(page3.body.data.hasMore).toBe(false);
    expect(page3.body.data.nextCursor).toBeNull();

    const contents = [page1, page2, page3].flatMap((p) =>
      p.body.data.messages.map((m: { content: string }) => m.content)
    );
    expect(contents).toEqual(["msg 5", "msg 4", "msg 3", "msg 2", "msg 1"]);
  });

  it("rejects a limit above the maximum with 400", async () => {
    const { admin, channel } = await setupChannel();

    const res = await api()
      .get(`/api/channels/${channel.id}/messages?limit=500`)
      .set(auth(admin.token));

    expect(res.status).toBe(400);
  });

  it("rejects a non-uuid channel id with 400", async () => {
    const { admin } = await setupChannel();

    const res = await api()
      .get("/api/channels/not-a-uuid/messages")
      .set(auth(admin.token));

    expect(res.status).toBe(400);
  });

  it("returns 401 without a token", async () => {
    const { channel } = await setupChannel();
    const res = await api().get(`/api/channels/${channel.id}/messages`);
    expect(res.status).toBe(401);
  });

  it("returns 403 for a user outside the workspace", async () => {
    const { admin, channel } = await setupChannel();
    await seedMessages(channel.id, admin.user.id, 1);
    const outsider = await registerUser();

    const res = await api()
      .get(`/api/channels/${channel.id}/messages`)
      .set(auth(outsider.token));

    expect(res.status).toBe(403);
  });

  it("returns 403 on a private channel the workspace member cannot access", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });
    await seedMessages(secret.id, admin.user.id, 2, "secret");

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const denied = await api()
      .get(`/api/channels/${secret.id}/messages`)
      .set(auth(member.token));
    expect(denied.status).toBe(403);

    // Granting channel membership opens it up.
    await api()
      .post(`/api/workspaces/${ws.id}/channels/${secret.id}/members`)
      .set(auth(admin.token))
      .send({ userId: member.user.id })
      .expect(201);

    // Regression guard: the denial above must NOT have been cached. The
    // response cache wraps res.json, which the error handler also uses, so a
    // cached 403 would be replayed here as a 200 with an error body.
    const allowed = await api()
      .get(`/api/channels/${secret.id}/messages`)
      .set(auth(member.token));
    expect(allowed.status).toBe(200);
    expect(allowed.body.success).toBe(true);
    expect(allowed.body.data.messages).toHaveLength(2);
  });

  it("does not cache error responses", async () => {
    const { admin, channel } = await setupChannel();
    await seedMessages(channel.id, admin.user.id, 1);
    const outsider = await registerUser();

    // Two identical denied requests: the second must still be a 403, not a
    // replay of the first one served as 200.
    const first = await api()
      .get(`/api/channels/${channel.id}/messages`)
      .set(auth(outsider.token));
    const second = await api()
      .get(`/api/channels/${channel.id}/messages`)
      .set(auth(outsider.token));

    expect(first.status).toBe(403);
    expect(second.status).toBe(403);
  });

  it("returns 404 for a channel that does not exist", async () => {
    const { admin } = await setupChannel();

    const res = await api()
      .get("/api/channels/3f8b1e2a-1c4d-4b6e-8a2f-9d0c1e2f3a4b/messages")
      .set(auth(admin.token));

    expect(res.status).toBe(404);
  });
});

describe("GET /api/workspaces/:workspaceId/messages/search", () => {
  it("finds messages case-insensitively and includes the channel", async () => {
    const { admin, ws, channel } = await setupChannel();
    await prisma.message.createMany({
      data: [
        {
          content: "Deploying to production",
          channelId: channel.id,
          userId: admin.user.id,
        },
        { content: "lunch plans?", channelId: channel.id, userId: admin.user.id },
      ],
    });

    const res = await api()
      .get(`/api/workspaces/${ws.id}/messages/search?q=DEPLOY`)
      .set(auth(admin.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      content: "Deploying to production",
      channel: { id: channel.id, name: "random" },
    });
  });

  it("returns an empty array when nothing matches", async () => {
    const { admin, ws, channel } = await setupChannel();
    await seedMessages(channel.id, admin.user.id, 2);

    const res = await api()
      .get(`/api/workspaces/${ws.id}/messages/search?q=zzzznothing`)
      .set(auth(admin.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it("returns an empty array when no query is given", async () => {
    const { admin, ws, channel } = await setupChannel();
    await seedMessages(channel.id, admin.user.id, 2);

    const res = await api()
      .get(`/api/workspaces/${ws.id}/messages/search`)
      .set(auth(admin.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it("never leaks messages from private channels the user cannot see", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const open = await createChannel(admin.token, ws.id, { name: "random" });
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });
    await prisma.message.createMany({
      data: [
        { content: "salary review notes", channelId: secret.id, userId: admin.user.id },
        {
          content: "salary is a public topic",
          channelId: open.id,
          userId: admin.user.id,
        },
      ],
    });

    const member = await registerUser();
    await joinWorkspace(member.token, ws.inviteCode);

    const asMember = await api()
      .get(`/api/workspaces/${ws.id}/messages/search?q=salary`)
      .set(auth(member.token));
    expect(asMember.status).toBe(200);
    expect(asMember.body.data.map((m: { content: string }) => m.content)).toEqual([
      "salary is a public topic",
    ]);

    // The admin belongs to the private channel and sees both.
    const asAdmin = await api()
      .get(`/api/workspaces/${ws.id}/messages/search?q=salary`)
      .set(auth(admin.token));
    expect(asAdmin.body.data).toHaveLength(2);
  });

  it("returns 403 for a non-member of the workspace", async () => {
    const { ws } = await setupChannel();
    const outsider = await registerUser();

    const res = await api()
      .get(`/api/workspaces/${ws.id}/messages/search?q=hello`)
      .set(auth(outsider.token));

    expect(res.status).toBe(403);
  });

  it("rejects a limit above the maximum with 400", async () => {
    const { admin, ws } = await setupChannel();

    const res = await api()
      .get(`/api/workspaces/${ws.id}/messages/search?q=hi&limit=999`)
      .set(auth(admin.token));

    expect(res.status).toBe(400);
  });
});
