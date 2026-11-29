import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z, type ZodRawShape } from "zod";
import { authenticate } from "./auth.js";
import { db } from "./db.js";
import { ah, assertUserInOrg, checkWriteFields, HttpError, need, readScope, redact, writeScope, type Entity } from "./policy.js";
import { audit, emailKey, emit, intel, norm } from "./services.js";

type Db = any; // dynamic Prisma delegate access

const opt = (max: number) => z.string().trim().max(max).optional().or(z.literal("").transform(() => undefined));
export const common = { custom: z.record(z.string(), z.unknown()).optional(), ownerId: z.string().uuid().optional(), teamId: z.string().uuid().optional() };
const email = z.string().trim().email().max(200).optional().or(z.literal("").transform(() => undefined));

export const leadShape: ZodRawShape = { name: z.string().trim().min(1).max(200), email, phone: opt(40), source: opt(60), company: opt(200), status: z.enum(["NEW", "CONTACTED", "QUALIFIED", "UNQUALIFIED"]).optional(), engagement: z.number().int().min(0).max(10).optional(), ...common };
export const contactShape: ZodRawShape = { consentEmail: z.boolean().optional(), firstName: z.string().trim().min(1).max(100), lastName: z.string().trim().min(1).max(100), email, phone: opt(40), title: opt(120), ...common };
export const companyShape: ZodRawShape = { name: z.string().trim().min(1).max(200), domain: opt(200), industry: opt(100), ...common };

export async function validateCustom(orgId: string, entity: string, custom: Record<string, unknown> | undefined) {
  if (!custom) return;
  const defs = await db.customFieldDef.findMany({ where: { orgId, entity } });
  for (const [k, v] of Object.entries(custom)) {
    const d = defs.find((x) => x.key === k);
    if (!d || typeof v !== (d.type === "text" ? "string" : d.type)) throw new HttpError(400, "invalid_custom_field", { field: k });
  }
}
const keysFor = (entity: Entity, d: Record<string, any>) => {
  const k: Record<string, unknown> = {};
  if (entity === "companies" && "name" in d) k.nameKey = norm(d.name);
  if ((entity === "leads" || entity === "contacts") && "email" in d) k.emailKey = emailKey(d.email);
  return k;
};

interface Cfg { path: string; entity: Entity; model: string; shape: ZodRawShape; search: string[]; filters: string[]; include?: object; scoreOnCreate?: boolean }

export function crud(c: Cfg) {
  const r = Router();
  const m = () => (db as Db)[c.model];
  const create = z.object(c.shape).strict();
  const update = z.object(c.shape).partial().extend({ revision: z.number().int().min(1) }).strict();
  const q = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25), q: z.string().max(100).optional(), sort: z.enum(["createdAt", "-createdAt"]).default("-createdAt") }).passthrough();
  const out = (u: any, rec: any) => redact(u, c.entity, rec);

  r.use(authenticate);
  r.get("/", ah(async (req, res) => {
    const u = req.user!; need(u, c.entity);
    const p = q.safeParse(req.query);
    if (!p.success) throw new HttpError(400, "validation");
    const where: Record<string, unknown> = { AND: [await readScope(u, c.entity)] };
    for (const f of c.filters) if (typeof req.query[f] === "string") (where.AND as any[]).push({ [f]: req.query[f] });
    if (p.data.q) (where.AND as any[]).push({ OR: c.search.map((f) => ({ [f]: { contains: p.data.q, mode: "insensitive" } })) });
    const [data, total] = await Promise.all([
      m().findMany({ where, include: c.include, take: p.data.limit, skip: (p.data.page - 1) * p.data.limit, orderBy: { createdAt: p.data.sort === "createdAt" ? "asc" : "desc" } }),
      m().count({ where }),
    ]);
    res.json({ data: data.map((x: any) => out(u, x)), page: p.data.page, limit: p.data.limit, total });
  }));

  r.get("/:id", ah(async (req, res) => {
    const u = req.user!; need(u, c.entity);
    const rec = await m().findFirst({ where: { AND: [{ id: req.params.id }, await readScope(u, c.entity)] }, include: c.include });
    if (!rec) throw new HttpError(404, "not_found"); // 404 (not 403) so IDs of other tenants/teams are not confirmed
    res.json(out(u, rec));
  }));

  r.post("/", ah(async (req, res) => {
    const u = req.user!; need(u, c.entity, true);
    const p = create.safeParse(req.body);
    if (!p.success) throw new HttpError(400, "validation", { issues: p.error.issues.map((i) => i.path.join(".")) });
    const d = p.data as Record<string, any>;
    checkWriteFields(u, c.entity, d);
    await validateCustom(u.org, c.entity, d.custom);
    const ownerTeam = d.ownerId ? await assertUserInOrg(u.org, d.ownerId) : u.team;
    const id = randomUUID();
    const data = { ...d, ...keysFor(c.entity, d), id, orgId: u.org, ownerId: d.ownerId ?? u.sub, teamId: d.teamId ?? ownerTeam };
    try {
      await db.$transaction(async (tx) => {
        await (tx as Db)[c.model].create({ data });
        await audit(tx, u.org, u.sub, `${c.entity}.create`, id);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HttpError(409, "duplicate");
      throw e;
    }
    if (c.scoreOnCreate) await scoreLead(u.org, id);
    if (c.entity === "leads") await emit(u.org, "lead.created", { entity: "lead", id, ownerId: data.ownerId, teamId: data.teamId, source: d.source ?? null }, `lead-${id}`);
    res.status(201).json(out(u, await m().findFirst({ where: { id, orgId: u.org }, include: c.include })));
  }));

  r.patch("/:id", ah(async (req, res) => {
    const u = req.user!; need(u, c.entity, true);
    const p = update.safeParse(req.body);
    if (!p.success) throw new HttpError(400, "validation");
    const { revision, ...d } = p.data as Record<string, any>;
    checkWriteFields(u, c.entity, d);
    await validateCustom(u.org, c.entity, d.custom);
    if (d.ownerId) { const t = await assertUserInOrg(u.org, d.ownerId); if (d.teamId === undefined) d.teamId = t; }
    const scope = await writeScope(u, c.entity);
    try {
      await db.$transaction(async (tx) => {
        const n = await (tx as Db)[c.model].updateMany({ where: { AND: [{ id: req.params.id }, scope, { revision }] }, data: { ...d, ...keysFor(c.entity, d), revision: { increment: 1 } } });
        if (n.count === 0) {
          const visible = await (tx as Db)[c.model].findFirst({ where: { AND: [{ id: req.params.id }, scope] }, select: { id: true } });
          throw visible ? new HttpError(409, "stale_revision") : new HttpError(404, "not_found");
        }
        await audit(tx, u.org, u.sub, `${c.entity}.update`, req.params.id, { fields: Object.keys(d) });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HttpError(409, "duplicate");
      throw e;
    }
    res.json(out(u, await m().findFirst({ where: { id: req.params.id, orgId: u.org }, include: c.include })));
  }));

  r.delete("/:id", ah(async (req, res) => {
    const u = req.user!; need(u, c.entity, true);
    const scope = await writeScope(u, c.entity);
    await db.$transaction(async (tx) => {
      const n = await (tx as Db)[c.model].deleteMany({ where: { AND: [{ id: req.params.id }, scope] } });
      if (n.count === 0) throw new HttpError(404, "not_found");
      await audit(tx, u.org, u.sub, `${c.entity}.delete`, req.params.id);
    });
    res.status(204).end();
  }));
  return r;
}

// Explainable scoring via the FastAPI service. Failure leaves score null (non-blocking by design).
export async function scoreLead(orgId: string, id: string) {
  const l = await db.lead.findFirst({ where: { id, orgId } });
  if (!l) return null;
  const s = await intel<{ score: number; factors: unknown[] }>("/v1/score", { email: l.email, phone: l.phone, company: l.company, source: l.source, engagement: l.engagement });
  if (!s) return null;
  await db.lead.updateMany({ where: { id, orgId }, data: { score: s.score, scoreExplain: s.factors as object } });
  return s;
}
