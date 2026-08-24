// ============================================
// INTEGRATION: auth endpoints
// ============================================
import { api, auth, registerUser } from "./helpers";

describe("POST /api/auth/register", () => {
  it("creates a user and returns a token (never the password)", async () => {
    const res = await api()
      .post("/api/auth/register")
      .send({ email: "New@Example.com", username: "newbie", password: "password123" });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data.user).toMatchObject({
      email: "new@example.com", // normalized by the validator
      username: "newbie",
    });
    expect(res.body.data.user).not.toHaveProperty("password");
  });

  it("rejects a duplicate email with 409", async () => {
    await registerUser({ email: "dupe@example.com", username: "first" });
    const res = await api()
      .post("/api/auth/register")
      .send({ email: "dupe@example.com", username: "second", password: "password123" });

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
  });

  it("rejects invalid input with 400 and field details", async () => {
    const res = await api()
      .post("/api/auth/register")
      .send({ email: "not-an-email", username: "x", password: "123" });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(Array.isArray(res.body.details)).toBe(true);
    expect(res.body.details.length).toBeGreaterThan(0);
  });
});

describe("POST /api/auth/login", () => {
  it("returns a token for correct credentials", async () => {
    await registerUser({ email: "login@example.com", password: "password123" });
    const res = await api()
      .post("/api/auth/login")
      .send({ email: "login@example.com", password: "password123" });

    expect(res.status).toBe(200);
    expect(res.body.data.token).toEqual(expect.any(String));
  });

  it("returns 401 for a wrong password", async () => {
    await registerUser({ email: "login2@example.com", password: "password123" });
    const res = await api()
      .post("/api/auth/login")
      .send({ email: "login2@example.com", password: "wrongpass" });

    expect(res.status).toBe(401);
  });

  it("returns 401 for an unknown email (no user enumeration)", async () => {
    const res = await api()
      .post("/api/auth/login")
      .send({ email: "ghost@example.com", password: "whatever" });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Invalid credentials");
  });
});

describe("GET /api/auth/me", () => {
  it("returns the current user for a valid token", async () => {
    const { token, user } = await registerUser();
    const res = await api().get("/api/auth/me").set(auth(token));

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(user.id);
  });

  it("returns 401 without a token", async () => {
    const res = await api().get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("returns 401 for a malformed token", async () => {
    const res = await api().get("/api/auth/me").set(auth("garbage.token.value"));
    expect(res.status).toBe(401);
  });
});
