import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Router, type Request } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "./auth.js";
import { db } from "./db.js";
import { ah, HttpError, readScope, writeScope } from "./policy.js";
import { audit, emailKey, emit } from "./services.js";

const uuid = z.string().uuid();
const secret = () => { const s = process.env.WEBHOOK_SECRET; if (!s || s.length < 16) throw new HttpError(503, "webhooks_not_configured"); return s; };
// Per-tenant signing key: HMAC(WEBHOOK_SECRET, orgId). Callers sign `${timestamp}.${rawBody}` and send x-timestamp + x-signature (hex).
export const orgKey = (orgId: string) => createHmac("sha256", secret()).update(orgId).digest();
export const sign = (orgId: string, ts: string, body: string) => createHmac("sha256", orgKey(orgId)).update(`${ts}.${body}`).digest("hex");

function verify(req: Request, orgId: string) {
  const ts = String(req.headers["x-timestamp"] ?? ""), sig = String(req.headers["x-signature"] ?? "");
  const raw = (req as Request & { rawBody?: Buffer }).rawBody?.toString("utf8") ?? "";
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new HttpError(401, "stale_or_missing_timestamp"); // replay window 5 min
  const want = Buffer.from(sign(orgId, ts, raw), "hex"), got = Buffer.from(/^[0-9a-f]{64}$/.test(sig) ? sig : "0".repeat(64), "hex");
  if (!timingSafeEqual(want, got)) throw new HttpError(401, "bad_signature");
}
const touch = (orgId: string, kind: string, error?: string) =>
  db.integration.upsert({ where: { orgId_kind: { orgId, kind } }, create: { orgId, kind, status: error ? "ERROR" : "ACTIVE", lastEventAt: new Date(), lastError: error }, update: { status: error ? "ERROR" : "ACTIVE", lastEventAt: new Date(), lastError: error ?? null } });
// First writer wins: unique (orgId, source, eventId) makes duplicate deliveries a no-op.
async function claim(orgId: string, source: string, eventId: string, payload: object) {
  try { await db.webhookEvent.create({ data: { orgId, source, eventId, status: "RECEIVED", payload } }); return true; }
  catch (e) { if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return false; throw e; }
}
const setStatus = (orgId: string, source: string, eventId: string, status: string) => db.webhookEvent.update({ where: { orgId_source_eventId: { orgId, source, eventId } }, data: { status } });

// Sandbox provider adapter: bounded by a timeout and one retry; never calls a real provider.
async function sandboxProvider(kind: "email" | "calendar", payload: object): Promise<{ id: string }> {
  const attempt = () => Promise.race([
    new Promise<{ id: string }>((res) => setTimeout(() => res({ id: `sandbox-${kind}-${randomUUID().slice(0, 8)}` }), 20)),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error("provider_timeout")), 2000)),
  ]);
  try { return await attempt(); } catch { return attempt(); } // retry once; sends are guarded by an idempotency claim so no double-send
}

export function integrationsRouter() {
  const r = Router();

  // ---- inbound, HMAC-verified, idempotent ----
  r.post("/integrations/lead-capture/:orgId", ah(async (req, res) => {
    const orgId = req.params.orgId; if (!uuid.safeParse(orgId).success) throw new HttpError(404, "not_found");
    verify(req, orgId);
    const p = z.object({ eventId: z.string().min(6).max(100), name: z.string().trim().min(1).max(200), email: z.string().email().max(200).optional(), phone: z.string().max(40).optional(), source: z.string().max(60).default("web-form"), consent: z.boolean() }).strict().safeParse(req.body);
    if (!p.success) throw new HttpError(400, "validation");
    if (!p.data.consent) throw new HttpError(422, "consent_required"); // never store a lead without recorded consent
    const owner = await db.user.findFirst({ where: { orgId, role: "ADMIN" }, orderBy: { createdAt: "asc" } });
    if (!owner) throw new HttpError(404, "not_found");
    if (!(await claim(orgId, "lead-capture", p.data.eventId, { source: p.data.source }))) return res.status(200).json({ duplicate: true });
    try {
      const id = randomUUID();
      await db.$transaction(async (tx) => {
        await tx.lead.create({ data: { id, orgId, ownerId: owner.id, teamId: owner.teamId, name: p.data.name, email: p.data.email, emailKey: emailKey(p.data.email), phone: p.data.phone, source: p.data.source, consent: true, consentAt: new Date() } });
        await audit(tx, orgId, null, "integrations.lead_capture", id, { eventId: p.data.eventId });
      });
      await setStatus(orgId, "lead-capture", p.data.eventId, "PROCESSED"); await touch(orgId, "lead-capture");
      await emit(orgId, "lead.created", { entity: "lead", id, ownerId: owner.id, teamId: owner.teamId, source: p.data.source }, `lead-${id}`);
      res.status(201).json({ id });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") { await setStatus(orgId, "lead-capture", p.data.eventId, "DUPLICATE_LEAD"); return res.status(200).json({ duplicate: true }); }
      await setStatus(orgId, "lead-capture", p.data.eventId, "FAILED"); await touch(orgId, "lead-capture", "processing failed");
      throw e;
    }
  }));

  r.post("/integrations/telephony/webhook/:orgId", ah(async (req, res) => {
    const orgId = req.params.orgId; if (!uuid.safeParse(orgId).success) throw new HttpError(404, "not_found");
    verify(req, orgId);
    const p = z.object({ eventId: z.string().min(6).max(100), from: z.string().min(5).max(40), direction: z.enum(["inbound", "outbound"]), durationSec: z.number().int().min(0).max(86400) }).strict().safeParse(req.body);
    if (!p.success) throw new HttpError(400, "validation");
    if (!(await claim(orgId, "telephony", p.data.eventId, { direction: p.data.direction }))) return res.status(200).json({ duplicate: true });
    const phone = p.data.from.replace(/[^\d+]/g, "");
    const c = await db.contact.findFirst({ where: { orgId, phone } });
    if (!c) { await setStatus(orgId, "telephony", p.data.eventId, "UNMATCHED"); await touch(orgId, "telephony"); return res.status(202).json({ matched: false }); }
    await db.activity.create({ data: { orgId, ownerId: c.ownerId, teamId: c.teamId, type: "CALL", subject: `${p.data.direction} call (${p.data.durationSec}s) [telephony mock]`, contactId: c.id } });
    await setStatus(orgId, "telephony", p.data.eventId, "PROCESSED"); await touch(orgId, "telephony");
    res.status(201).json({ matched: true });
  }));

  // ---- outbound sandbox adapters (authenticated) ----
  const sellers = requireRole("SALES_REP", "SALES_MANAGER", "ADMIN");
  r.post("/integrations/email/send", authenticate, sellers, ah(async (req, res) => {
    const u = req.user!;
    const p = z.object({ contactId: uuid, subject: z.string().trim().min(1).max(200), body: z.string().max(5000), idempotencyKey: z.string().min(8).max(100) }).strict().safeParse(req.body);
    if (!p.success) throw new HttpError(400, "validation");
    const c = await db.contact.findFirst({ where: { AND: [{ id: p.data.contactId }, await writeScope(u, "contacts")] } });
    if (!c) throw new HttpError(404, "not_found");
    if (!c.email) throw new HttpError(422, "contact_has_no_email");
    if (!c.consentEmail) throw new HttpError(409, "consent_required");
    if (!(await claim(u.org, "email-out", p.data.idempotencyKey, { to: c.id }))) return res.status(200).json({ duplicate: true });
    try {
      const out = await sandboxProvider("email", p.data);
      await db.activity.create({ data: { orgId: u.org, ownerId: u.sub, teamId: u.team, type: "EMAIL", subject: `[sandbox] ${p.data.subject}`, body: p.data.body, contactId: c.id } });
      await setStatus(u.org, "email-out", p.data.idempotencyKey, "SENT_SANDBOX"); await touch(u.org, "email");
      res.status(201).json({ providerId: out.id, sandbox: true });
    } catch { await setStatus(u.org, "email-out", p.data.idempotencyKey, "FAILED"); await touch(u.org, "email", "provider error"); throw new HttpError(502, "provider_unavailable"); }
  }));
  r.post("/integrations/calendar/events", authenticate, sellers, ah(async (req, res) => {
    const u = req.user!;
    const p = z.object({ opportunityId: uuid, title: z.string().trim().min(1).max(200), startsAt: z.coerce.date(), idempotencyKey: z.string().min(8).max(100) }).strict().safeParse(req.body);
    if (!p.success) throw new HttpError(400, "validation");
    if (!(await db.opportunity.findFirst({ where: { AND: [{ id: p.data.opportunityId }, await readScope(u, "opportunities")] }, select: { id: true } }))) throw new HttpError(404, "not_found");
    if (!(await claim(u.org, "calendar-out", p.data.idempotencyKey, {}))) return res.status(200).json({ duplicate: true });
    const out = await sandboxProvider("calendar", p.data);
    await db.$transaction([
      db.task.create({ data: { orgId: u.org, ownerId: u.sub, teamId: u.team, title: `[calendar sandbox] ${p.data.title}`, dueAt: p.data.startsAt, opportunityId: p.data.opportunityId, source: "calendar" } }),
      db.activity.create({ data: { orgId: u.org, ownerId: u.sub, teamId: u.team, type: "FOLLOWUP", subject: `[sandbox] meeting: ${p.data.title}`, opportunityId: p.data.opportunityId } }),
    ]);
    await setStatus(u.org, "calendar-out", p.data.idempotencyKey, "SENT_SANDBOX"); await touch(u.org, "calendar");
    res.status(201).json({ providerId: out.id, sandbox: true });
  }));
  r.get("/integrations", authenticate, requireRole("SALES_MANAGER", "ADMIN"), ah(async (req, res) => {
    const rows = await db.integration.findMany({ where: { orgId: req.user!.org } });
    const kinds = ["email", "calendar", "telephony", "lead-capture"];
    res.json({ data: kinds.map((k) => rows.find((x) => x.kind === k) ?? { kind: k, status: "SANDBOX", lastEventAt: null, lastError: null }), note: "email/calendar/telephony are sandbox or mock adapters; no real provider is called" });
  }));
  return r;
}
