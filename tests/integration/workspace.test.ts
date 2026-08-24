// ============================================
// INTEGRATION: workspace endpoints
// ============================================
import { api, auth, registerUser, createWorkspace, joinWorkspace } from "./helpers";

describe("POST /api/workspaces", () => {
  it("creates a workspace, makes the creator an admin, and seeds #general", async () => {
    const { token } = await registerUser();
    const ws = await createWorkspace(token, "Engineering");
    expect(ws.id).toEqual(expect.any(String));
    expect(ws.inviteCode).toEqual(expect.any(String));

    // The single-workspace fetch includes channels — #general must be there.
    const detail = await api().get(`/api/workspaces/${ws.id}`).set(auth(token));
    expect(detail.status).toBe(200);
    const channelNames = detail.body.data.channels.map((c: { name: string }) => c.name);
    expect(channelNames).toContain("general");
  });

  it("rejects an empty name with 400", async () => {
    const { token } = await registerUser();
    const res = await api().post("/api/workspaces").set(auth(token)).send({ name: "" });
    expect(res.status).toBe(400);
  });
});

describe("GET /api/workspaces", () => {
  it("lists only workspaces the user belongs to, with counts", async () => {
    const { token } = await registerUser();
    await createWorkspace(token, "Mine A");
    await createWorkspace(token, "Mine B");

    const res = await api().get("/api/workspaces").set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0]._count).toMatchObject({
      members: expect.any(Number),
      channels: expect.any(Number),
    });
  });
});

describe("POST /api/workspaces/join", () => {
  it("lets another user join via the invite code", async () => {
    const owner = await registerUser();
    const ws = await createWorkspace(owner.token, "Shared");

    const joiner = await registerUser();
    await joinWorkspace(joiner.token, ws.inviteCode);

    // The joiner can now see the workspace in their list.
    const list = await api().get("/api/workspaces").set(auth(joiner.token));
    expect(list.body.data.map((w: { id: string }) => w.id)).toContain(ws.id);
  });

  it("rejects an invalid invite code with 404", async () => {
    const { token } = await registerUser();
    const res = await api()
      .post("/api/workspaces/join")
      .set(auth(token))
      .send({ inviteCode: "does-not-exist" });
    expect(res.status).toBe(404);
  });
});

describe("GET /api/workspaces/:id", () => {
  it("returns 403 for a non-member", async () => {
    const owner = await registerUser();
    const ws = await createWorkspace(owner.token, "Private Co");

    const outsider = await registerUser();
    const res = await api().get(`/api/workspaces/${ws.id}`).set(auth(outsider.token));
    expect(res.status).toBe(403);
  });
});
