// ============================================
// INTEGRATION TEST HELPERS
// ============================================
// Thin wrappers around the real HTTP API (via supertest) so each test reads
// like a user story: register a user, create a workspace, post to a channel.
// Everything goes through the actual middleware/validation/controllers.

import request from "supertest";
import app from "../../src/app";

export interface TestUser {
  token: string;
  user: { id: string; email: string; username: string };
}

// Monotonic within a test file so generated emails/usernames never collide.
let counter = 0;
function nextId(): string {
  counter += 1;
  return String(counter);
}

/** The supertest agent bound to the Express app. */
export const api = () => request(app);

/** Authorization header helper. */
export function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

/** Register a fresh user through the real endpoint and return their token. */
export async function registerUser(
  overrides: Partial<{ email: string; username: string; password: string }> = {}
): Promise<TestUser> {
  const id = nextId();
  const body = {
    email: overrides.email ?? `user${id}@example.com`,
    username: overrides.username ?? `user${id}`,
    password: overrides.password ?? "password123",
  };
  const res = await request(app).post("/api/auth/register").send(body);
  if (res.status !== 201) {
    throw new Error(`registerUser failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { token: res.body.data.token, user: res.body.data.user };
}

/** Create a workspace (creator becomes ADMIN, #general is auto-created). */
export async function createWorkspace(
  token: string,
  name = "Test Workspace"
): Promise<{ id: string; name: string; inviteCode: string }> {
  const res = await request(app)
    .post("/api/workspaces")
    .set(auth(token))
    .send({ name });
  if (res.status !== 201) {
    throw new Error(
      `createWorkspace failed: ${res.status} ${JSON.stringify(res.body)}`
    );
  }
  return res.body.data;
}

/** Join an existing workspace via its invite code. */
export async function joinWorkspace(token: string, inviteCode: string): Promise<void> {
  const res = await request(app)
    .post("/api/workspaces/join")
    .set(auth(token))
    .send({ inviteCode });
  if (res.status !== 200) {
    throw new Error(`joinWorkspace failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
}

/** Create a channel in a workspace. */
export async function createChannel(
  token: string,
  workspaceId: string,
  opts: { name: string; isPrivate?: boolean }
): Promise<{ id: string; name: string; isPrivate: boolean }> {
  const res = await request(app)
    .post(`/api/workspaces/${workspaceId}/channels`)
    .set(auth(token))
    .send(opts);
  if (res.status !== 201) {
    throw new Error(`createChannel failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}
