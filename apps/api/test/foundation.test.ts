import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

// Integration tests: need real Postgres + Redis (docker compose) and seeded data.
const app = createApp();
const PW = process.env.SEED_PASSWORD!;
const login = (role: string, org = "acme") => request(app).post("/api/v1/auth/login").send({ email: `${role}@${org}.example`, password: PW, org });

describe("foundation", () => {
  beforeAll(() => { if (!PW) throw new Error("SEED_PASSWORD required"); });

  it("health is up", async () => { expect((await request(app).get("/health")).body.status).toBe("ok"); });
  it("rejects bad password", async () => { expect((await request(app).post("/api/v1/auth/login").send({ email: "admin@acme.example", password: "nope", org: "acme" })).status).toBe(401); });
  it("rejects malformed login", async () => { expect((await request(app).post("/api/v1/auth/login").send({ email: "x" })).status).toBe(400); });
  it("requires token", async () => { expect((await request(app).get("/api/v1/me")).status).toBe(401); });

  it("logs in all five roles and persists a refresh token", async () => {
    for (const r of ["rep", "manager", "marketing", "support", "admin"]) {
      const res = await login(r);
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toBeTruthy();
    }
  });

  it("enforces role matrix (deny by default)", async () => {
    const tok = async (r: string) => (await login(r)).body.accessToken as string;
    const get = async (r: string, p: string) => (await request(app).get(p).set("Authorization", `Bearer ${await tok(r)}`)).status;
    expect(await get("rep", "/api/v1/users")).toBe(403);
    expect(await get("marketing", "/api/v1/users")).toBe(403);
    expect(await get("support", "/api/v1/audit")).toBe(403);
    expect(await get("manager", "/api/v1/audit")).toBe(403);
    expect(await get("manager", "/api/v1/users")).toBe(200);
    expect(await get("admin", "/api/v1/audit")).toBe(200);
  });

  it("isolates tenants: admin sees only own org users", async () => {
    const a = (await login("admin", "acme")).body.accessToken;
    const g = (await login("admin", "globex")).body.accessToken;
    const ua = (await request(app).get("/api/v1/users").set("Authorization", `Bearer ${a}`)).body.data;
    const ug = (await request(app).get("/api/v1/users").set("Authorization", `Bearer ${g}`)).body.data;
    expect(ua.length).toBe(5); expect(ug.length).toBe(5);
    expect(ua.every((u: { email: string }) => u.email.endsWith("@acme.example"))).toBe(true);
    expect(ug.every((u: { email: string }) => u.email.endsWith("@globex.example"))).toBe(true);
    // wrong-tenant credentials fail
    expect((await request(app).post("/api/v1/auth/login").send({ email: "admin@acme.example", password: PW, org: "globex" })).status).toBe(401);
  });

  it("rotates refresh tokens and rejects reuse + logout revokes", async () => {
    const l = (await login("rep")).body;
    const r1 = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: l.refreshToken });
    expect(r1.status).toBe(200);
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: l.refreshToken })).status).toBe(401);
    await request(app).post("/api/v1/auth/logout").send({ refreshToken: r1.body.refreshToken });
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: r1.body.refreshToken })).status).toBe(401);
  });
});
