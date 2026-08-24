// ============================================
// INTEGRATION: channel endpoints + access control
// ============================================
// The private-channel rules are the security-critical part of this API, so most
// of this file is about who can and cannot see what.

import {
  api,
  auth,
  registerUser,
  createWorkspace,
  joinWorkspace,
  createChannel,
} from "./helpers";

/** Register a second user and put them in the workspace as a plain MEMBER. */
async function addMember(inviteCode: string) {
  const member = await registerUser();
  await joinWorkspace(member.token, inviteCode);
  return member;
}

describe("POST /api/workspaces/:workspaceId/channels", () => {
  it("creates a public channel and enrolls the creator as a member", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);

    const channel = await createChannel(admin.token, ws.id, { name: "random" });
    expect(channel).toMatchObject({ name: "random", isPrivate: false });

    const members = await api()
      .get(`/api/workspaces/${ws.id}/channels/${channel.id}/members`)
      .set(auth(admin.token));

    expect(members.status).toBe(200);
    expect(members.body.data.map((m: { userId: string }) => m.userId)).toEqual([
      admin.user.id,
    ]);
  });

  it("lowercases the channel name", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "DevOps" });
    expect(channel.name).toBe("devops");
  });

  it("rejects a duplicate channel name with 409", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    await createChannel(admin.token, ws.id, { name: "design" });

    const res = await api()
      .post(`/api/workspaces/${ws.id}/channels`)
      .set(auth(admin.token))
      .send({ name: "design" });

    expect(res.status).toBe(409);
  });

  it("rejects an invalid channel name with 400", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);

    const res = await api()
      .post(`/api/workspaces/${ws.id}/channels`)
      .set(auth(admin.token))
      .send({ name: "has spaces" });

    expect(res.status).toBe(400);
  });

  it("returns 403 when the caller is not a workspace member", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const outsider = await registerUser();

    const res = await api()
      .post(`/api/workspaces/${ws.id}/channels`)
      .set(auth(outsider.token))
      .send({ name: "sneaky" });

    expect(res.status).toBe(403);
  });

  it("lets only admins create private channels", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const member = await addMember(ws.inviteCode);

    const asMember = await api()
      .post(`/api/workspaces/${ws.id}/channels`)
      .set(auth(member.token))
      .send({ name: "member-secret", isPrivate: true });
    expect(asMember.status).toBe(403);

    const asAdmin = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });
    expect(asAdmin.isPrivate).toBe(true);
  });
});

describe("GET /api/workspaces/:workspaceId/channels", () => {
  it("hides private channels the user does not belong to", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    await createChannel(admin.token, ws.id, { name: "announcements" });
    await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });

    const member = await addMember(ws.inviteCode);
    const res = await api()
      .get(`/api/workspaces/${ws.id}/channels`)
      .set(auth(member.token));

    expect(res.status).toBe(200);
    const names = res.body.data.map((c: { name: string }) => c.name);
    expect(names).toEqual(expect.arrayContaining(["general", "announcements"]));
    expect(names).not.toContain("leadership");
  });

  it("shows the admin their own private channels", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });

    const res = await api()
      .get(`/api/workspaces/${ws.id}/channels`)
      .set(auth(admin.token));

    const names = res.body.data.map((c: { name: string }) => c.name);
    expect(names).toContain("leadership");
  });

  it("returns 403 for a non-member", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const outsider = await registerUser();

    const res = await api()
      .get(`/api/workspaces/${ws.id}/channels`)
      .set(auth(outsider.token));

    expect(res.status).toBe(403);
  });
});

describe("GET /api/workspaces/:workspaceId/channels/:channelId", () => {
  it("returns 403 on a private channel the user does not belong to", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });
    const member = await addMember(ws.inviteCode);

    const res = await api()
      .get(`/api/workspaces/${ws.id}/channels/${secret.id}`)
      .set(auth(member.token));

    expect(res.status).toBe(403);
  });

  it("allows any workspace member into a public channel", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const open = await createChannel(admin.token, ws.id, { name: "random" });
    const member = await addMember(ws.inviteCode);

    const res = await api()
      .get(`/api/workspaces/${ws.id}/channels/${open.id}`)
      .set(auth(member.token));

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(open.id);
  });

  it("returns 404 for a channel that does not exist", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);

    const res = await api()
      .get(`/api/workspaces/${ws.id}/channels/3f8b1e2a-1c4d-4b6e-8a2f-9d0c1e2f3a4b`)
      .set(auth(admin.token));

    expect(res.status).toBe(404);
  });
});

describe("POST /api/workspaces/:workspaceId/channels/:channelId/members", () => {
  it("grants access to a private channel once the user is added", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });
    const member = await addMember(ws.inviteCode);

    // Before: invisible in the list and forbidden directly.
    const before = await api()
      .get(`/api/workspaces/${ws.id}/channels`)
      .set(auth(member.token));
    expect(before.body.data.map((c: { name: string }) => c.name)).not.toContain(
      "leadership"
    );

    const add = await api()
      .post(`/api/workspaces/${ws.id}/channels/${secret.id}/members`)
      .set(auth(admin.token))
      .send({ userId: member.user.id });
    expect(add.status).toBe(201);

    // After: visible in the list (proves the cached list was invalidated)...
    const after = await api()
      .get(`/api/workspaces/${ws.id}/channels`)
      .set(auth(member.token));
    expect(after.body.data.map((c: { name: string }) => c.name)).toContain(
      "leadership"
    );

    // ...and reachable directly.
    const detail = await api()
      .get(`/api/workspaces/${ws.id}/channels/${secret.id}`)
      .set(auth(member.token));
    expect(detail.status).toBe(200);
  });

  it("rejects adding someone who is not in the workspace with 400", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });
    const outsider = await registerUser();

    const res = await api()
      .post(`/api/workspaces/${ws.id}/channels/${channel.id}/members`)
      .set(auth(admin.token))
      .send({ userId: outsider.user.id });

    expect(res.status).toBe(400);
  });

  it("rejects a duplicate membership with 409", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "random" });

    const res = await api()
      .post(`/api/workspaces/${ws.id}/channels/${channel.id}/members`)
      .set(auth(admin.token))
      .send({ userId: admin.user.id }); // creator is already enrolled

    expect(res.status).toBe(409);
  });

  it("returns 403 when the requester has no access to the private channel", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const secret = await createChannel(admin.token, ws.id, {
      name: "leadership",
      isPrivate: true,
    });
    const member = await addMember(ws.inviteCode);

    // A member with no access to the channel cannot add themselves to it.
    const res = await api()
      .post(`/api/workspaces/${ws.id}/channels/${secret.id}/members`)
      .set(auth(member.token))
      .send({ userId: member.user.id });

    expect(res.status).toBe(403);
  });
});

describe("DELETE /api/workspaces/:workspaceId/channels/:channelId", () => {
  it("deletes a channel as admin", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "temp" });

    const del = await api()
      .delete(`/api/workspaces/${ws.id}/channels/${channel.id}`)
      .set(auth(admin.token));
    expect(del.status).toBe(200);

    const list = await api()
      .get(`/api/workspaces/${ws.id}/channels`)
      .set(auth(admin.token));
    expect(list.body.data.map((c: { name: string }) => c.name)).not.toContain("temp");
  });

  it("refuses to delete #general", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);

    const list = await api()
      .get(`/api/workspaces/${ws.id}/channels`)
      .set(auth(admin.token));
    const general = list.body.data.find((c: { name: string }) => c.name === "general");

    const res = await api()
      .delete(`/api/workspaces/${ws.id}/channels/${general.id}`)
      .set(auth(admin.token));

    expect(res.status).toBe(400);
  });

  it("returns 403 for a non-admin", async () => {
    const admin = await registerUser();
    const ws = await createWorkspace(admin.token);
    const channel = await createChannel(admin.token, ws.id, { name: "temp" });
    const member = await addMember(ws.inviteCode);

    const res = await api()
      .delete(`/api/workspaces/${ws.id}/channels/${channel.id}`)
      .set(auth(member.token));

    expect(res.status).toBe(403);
  });
});
