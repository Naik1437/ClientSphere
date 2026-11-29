import { randomUUID } from "node:crypto";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { authenticate, hashToken, newRefresh, requireRole, sign, verifyPw } from "./auth.js";
import { cfg } from "./config.js";
import { db, redis } from "./db.js";
import { queue } from "./queue.js";
import { crmRouter } from "./routes.js";
import { integrationsRouter } from "./integrations.js";
import { HttpError } from "./policy.js";
import { envInt, rateLimit } from "./rate.js";

const metrics = { count: {} as Record<string, number>, ms: 0, n: 0, start: Date.now() };
const REFRESH_MS = 7 * 864e5;
export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(cors({ origin: cfg.cors }));
  app.use((_q, res, next) => { res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("X-Frame-Options", "DENY"); res.setHeader("Referrer-Policy", "no-referrer"); res.setHeader("Strict-Transport-Security", "max-age=31536000"); next(); });
  app.use(express.json({ limit: "100kb", verify: (req, _res, buf) => { (req as unknown as { rawBody: Buffer }).rawBody = buf; } }));
  app.use((req, res, next) => {
    req.id = (req.headers["x-request-id"] as string) || randomUUID();
    res.setHeader("x-request-id", req.id);
    const t = Date.now();
    res.on("finish", () => { const k = `${req.method} ${res.statusCode >= 500 ? "5xx" : res.statusCode >= 400 ? "4xx" : "2xx"}`; metrics.count[k] = (metrics.count[k] ?? 0) + 1; metrics.ms += Date.now() - t; metrics.n++; console.log(JSON.stringify({ level: "info", reqId: req.id, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t })); });
    next();
  });

  // Prometheus-style text metrics. If METRICS_TOKEN is set, a matching bearer token is required.
  app.get("/metrics", (req, res) => {
    const t = process.env.METRICS_TOKEN;
    if (t && req.headers.authorization !== `Bearer ${t}`) return res.status(401).end();
    const lines = ["# TYPE http_requests_total counter", ...Object.entries(metrics.count).map(([k, v]) => { const [m, c] = k.split(" "); return `http_requests_total{method="${m}",class="${c}"} ${v}`; }),
      "# TYPE http_request_duration_ms_sum counter", `http_request_duration_ms_sum ${metrics.ms}`, "# TYPE http_request_duration_ms_count counter", `http_request_duration_ms_count ${metrics.n}`,
      "# TYPE process_uptime_seconds gauge", `process_uptime_seconds ${Math.round((Date.now() - metrics.start) / 1000)}`];
    res.type("text/plain").send(lines.join("\n") + "\n");
  });
  app.get("/health", (_q, r) => r.json({ status: "ok", service: "api" }));
  app.get("/ready", async (_q, r) => {
    const checks: Record<string, string> = {};
    try { await db.$queryRaw`SELECT 1`; checks.postgres = "ok"; } catch { checks.postgres = "down"; }
    try { checks.redis = (await redis().ping()) === "PONG" ? "ok" : "down"; } catch { checks.redis = "down"; }
    try { const x = await fetch(`${cfg.intelligence}/health`, { signal: AbortSignal.timeout(2000) }); checks.intelligence = x.ok ? "ok" : "down"; } catch { checks.intelligence = "down"; }
    const ok = Object.values(checks).every((v) => v === "ok");
    r.status(ok ? 200 : 503).json({ status: ok ? "ready" : "degraded", checks });
  });

  const v1 = express.Router();
  v1.use(rateLimit("global", envInt("RATE_MAX", 300)));
  v1.use("/auth/login", rateLimit("login", envInt("RATE_LOGIN_MAX", 20)));
  const login = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200), org: z.string().min(1).max(100) });
  v1.post("/auth/login", async (req, res) => {
    const p = login.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: { code: "validation", requestId: req.id } });
    const org = await db.organization.findFirst({ where: { name: p.data.org } });
    const user = org && (await db.user.findUnique({ where: { orgId_email: { orgId: org.id, email: p.data.email.toLowerCase() } } }));
    if (!user || !(await verifyPw(p.data.password, user.passwordHash)))
      return res.status(401).json({ error: { code: "invalid_credentials", requestId: req.id } });
    const refresh = newRefresh();
    await db.refreshToken.create({ data: { userId: user.id, familyId: randomUUID(), tokenHash: hashToken(refresh), expiresAt: new Date(Date.now() + REFRESH_MS) } });
    await db.auditLog.create({ data: { orgId: user.orgId, userId: user.id, action: "login" } });
    res.json({ accessToken: sign({ sub: user.id, org: user.orgId, role: user.role, team: user.teamId }), refreshToken: refresh, user: { id: user.id, email: user.email, role: user.role } });
  });
  // Rotating refresh: old token revoked; reuse of a revoked token is rejected.
  v1.post("/auth/refresh", async (req, res) => {
    const t = z.object({ refreshToken: z.string().min(10).max(200) }).safeParse(req.body);
    if (!t.success) return res.status(400).json({ error: { code: "validation", requestId: req.id } });
    const rec = await db.refreshToken.findUnique({ where: { tokenHash: hashToken(t.data.refreshToken) }, include: { user: true } });
    if (!rec || rec.expiresAt < new Date()) return res.status(401).json({ error: { code: "invalid_refresh", requestId: req.id } });
    if (rec.revokedAt) { await db.refreshToken.updateMany({ where: { familyId: rec.familyId, revokedAt: null }, data: { revokedAt: new Date() } }); return res.status(401).json({ error: { code: "refresh_family_revoked", requestId: req.id } }); }
    const next = newRefresh();
    await db.$transaction([
      db.refreshToken.update({ where: { id: rec.id }, data: { revokedAt: new Date() } }),
      db.refreshToken.create({ data: { userId: rec.userId, familyId: rec.familyId, tokenHash: hashToken(next), expiresAt: new Date(Date.now() + REFRESH_MS) } }),
    ]);
    const u = rec.user;
    res.json({ accessToken: sign({ sub: u.id, org: u.orgId, role: u.role, team: u.teamId }), refreshToken: next });
  });
  v1.post("/auth/logout", async (req, res) => {
    const t = z.object({ refreshToken: z.string().min(10).max(200) }).safeParse(req.body);
    if (t.success) { const rec = await db.refreshToken.findUnique({ where: { tokenHash: hashToken(t.data.refreshToken) } }); if (rec) await db.refreshToken.updateMany({ where: { familyId: rec.familyId, revokedAt: null }, data: { revokedAt: new Date() } }); }
    res.status(204).end();
  });
  v1.get("/me", authenticate, (req, res) => res.json({ user: req.user }));
  // Tenant-scoped: org always comes from the token, never from the request.
  v1.get("/users", authenticate, requireRole("ADMIN", "SALES_MANAGER"), async (req, res) => {
    const users = await db.user.findMany({ where: { orgId: req.user!.org }, select: { id: true, email: true, name: true, role: true }, take: 100, orderBy: { email: "asc" } });
    res.json({ data: users });
  });
  v1.get("/audit", authenticate, requireRole("ADMIN"), async (req, res) => {
    res.json({ data: await db.auditLog.findMany({ where: { orgId: req.user!.org }, take: 50, orderBy: { createdAt: "desc" } }) });
  });
  // Enqueue a ping job; the worker persists an audit row (proves API -> Redis -> worker -> Postgres).
  v1.post("/jobs/ping", authenticate, requireRole("ADMIN"), async (req, res) => {
    const jobId = `ping-${randomUUID()}`;
    await queue().add("ping", { orgId: req.user!.org }, { jobId, attempts: 3, backoff: { type: "exponential", delay: 500 } });
    res.status(202).json({ jobId });
  });
  v1.use(crmRouter());
  v1.use(integrationsRouter());
  app.use("/api/v1", v1);

  app.use((req, res) => res.status(404).json({ error: { code: "not_found", requestId: req.id } }));
  app.use((err: unknown, req: Request, res: Response, _n: NextFunction) => {
    if ((err as { type?: string })?.type === "entity.parse.failed") return res.status(400).json({ error: { code: "malformed_json", requestId: req.id } });
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, ...err.extra, requestId: req.id } });
    console.error(JSON.stringify({ level: "error", reqId: req.id, msg: err instanceof Error ? err.message : "unknown" }));
    res.status(500).json({ error: { code: "internal", requestId: req.id } });
  });
  return app;
}
