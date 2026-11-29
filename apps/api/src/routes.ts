import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "./auth.js";
import { companyShape, contactShape, crud, leadShape, scoreLead, validateCustom } from "./crud.js";
import { db } from "./db.js";
import { ah, assertUserInOrg, canRead, checkWriteFields, HttpError, isLead, need, readScope, redact, writeScope, type Entity } from "./policy.js";
import { audit, emit, emailKey, intel, moveOpportunity, norm } from "./services.js";
import { queue } from "./queue.js";

const uuid = z.string().uuid();
const bad = (p: { success: boolean; error?: z.ZodError }) => { if (!p.success) throw new HttpError(400, "validation", { issues: p.error!.issues.map((i) => i.path.join(".")) }); };
const p2002 = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

export function crmRouter() {
  const r = Router();

  // ---- leads / contacts / companies (generic, tenant+team+owner scoped) ----
  r.use("/leads", crud({ path: "leads", entity: "leads", model: "lead", shape: leadShape, search: ["name", "email", "company"], filters: ["status", "ownerId", "source"], scoreOnCreate: true }));
  r.use("/contacts", (() => {
    const base = crud({ path: "contacts", entity: "contacts", model: "contact", shape: contactShape, search: ["firstName", "lastName", "email"], filters: ["ownerId"], include: { companies: { include: { company: { select: { id: true, name: true } } } } } });
    // many-to-many links live next to the contact routes
    const l = Router();
    l.post("/:id/companies", authenticate, ah(async (req, res) => {
      const u = req.user!; need(u, "contacts", true);
      const b = z.object({ companyId: uuid, role: z.string().max(80).optional() }).safeParse(req.body); bad(b);
      const c = await db.contact.findFirst({ where: { AND: [{ id: req.params.id }, await writeScope(u, "contacts")] }, select: { id: true } });
      const co = await db.company.findFirst({ where: { AND: [{ id: b.data!.companyId }, await readScope(u, "companies")] }, select: { id: true } });
      if (!c || !co) throw new HttpError(404, "not_found");
      try { await db.contactCompany.create({ data: { contactId: c.id, companyId: co.id, orgId: u.org, role: b.data!.role } }); }
      catch (e) { if (p2002(e)) throw new HttpError(409, "already_linked"); throw e; }
      await audit(db, u.org, u.sub, "contacts.link", c.id, { companyId: co.id });
      res.status(201).json({ contactId: c.id, companyId: co.id });
    }));
    l.delete("/:id/companies/:companyId", authenticate, ah(async (req, res) => {
      const u = req.user!; need(u, "contacts", true);
      const c = await db.contact.findFirst({ where: { AND: [{ id: req.params.id }, await writeScope(u, "contacts")] }, select: { id: true } });
      if (!c) throw new HttpError(404, "not_found");
      const n = await db.contactCompany.deleteMany({ where: { contactId: c.id, companyId: req.params.companyId, orgId: u.org } });
      if (!n.count) throw new HttpError(404, "not_found");
      res.status(204).end();
    }));
    const m = Router(); m.use(l); m.use(base); return m;
  })());
  r.use("/companies", crud({ path: "companies", entity: "companies", model: "company", shape: companyShape, search: ["name", "domain"], filters: ["ownerId", "industry"], include: { contacts: { include: { contact: { select: { id: true, firstName: true, lastName: true } } } } } }));
  r.post("/leads/:id/score", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "leads", true);
    if (!(await db.lead.findFirst({ where: { AND: [{ id: req.params.id }, await writeScope(u, "leads")] }, select: { id: true } }))) throw new HttpError(404, "not_found");
    const s = await scoreLead(u.org, req.params.id);
    if (!s) throw new HttpError(503, "scoring_unavailable");
    res.json(s);
  }));

  // ---- pipelines & opportunities ----
  r.get("/pipelines", authenticate, ah(async (req, res) => {
    need(req.user!, "opportunities");
    res.json({ data: await db.pipeline.findMany({ where: { orgId: req.user!.org }, include: { stages: { orderBy: { position: "asc" } } } }) });
  }));
  const oppShape = { title: z.string().trim().min(1).max(200), amount: z.number().min(0).max(1e9).optional(), companyId: uuid.optional(), contactId: uuid.optional(), closeDate: z.coerce.date().optional(), pipelineId: uuid.optional(), custom: z.record(z.string(), z.unknown()).optional(), ownerId: uuid.optional(), teamId: uuid.optional() };
  const oppOut = (u: any, o: any) => redact(u, "opportunities", { ...o, amount: Number(o.amount) });
  const oppInc = { stage: true, company: { select: { id: true, name: true } }, contact: { select: { id: true, firstName: true, lastName: true } }, members: true };
  r.get("/opportunities", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "opportunities");
    const p = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query); bad(p);
    const where = await readScope(u, "opportunities");
    const [data, total] = await Promise.all([db.opportunity.findMany({ where, include: oppInc, take: p.data!.limit, skip: (p.data!.page - 1) * p.data!.limit, orderBy: { createdAt: "desc" } }), db.opportunity.count({ where })]);
    res.json({ data: data.map((o) => oppOut(u, o)), page: p.data!.page, limit: p.data!.limit, total });
  }));
  r.get("/opportunities/:id", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "opportunities");
    const o = await db.opportunity.findFirst({ where: { AND: [{ id: req.params.id }, await readScope(u, "opportunities")] }, include: oppInc });
    if (!o) throw new HttpError(404, "not_found");
    res.json(oppOut(u, o));
  }));
  r.post("/opportunities", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "opportunities", true);
    const p = z.object(oppShape).strict().safeParse(req.body); bad(p);
    const d = p.data!; checkWriteFields(u, "opportunities", d);
    await validateCustom(u.org, "opportunities", d.custom);
    const ownerTeam = d.ownerId ? await assertUserInOrg(u.org, d.ownerId) : u.team;
    const pipe = await db.pipeline.findFirst({ where: { orgId: u.org, ...(d.pipelineId ? { id: d.pipelineId } : {}) }, include: { stages: { orderBy: { position: "asc" } } } });
    if (!pipe) throw new HttpError(400, "unknown_pipeline");
    if (d.companyId && !(await db.company.findFirst({ where: { id: d.companyId, orgId: u.org }, select: { id: true } }))) throw new HttpError(400, "unknown_company");
    if (d.contactId && !(await db.contact.findFirst({ where: { id: d.contactId, orgId: u.org }, select: { id: true } }))) throw new HttpError(400, "unknown_contact");
    const id = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.opportunity.create({ data: { ...d, id, orgId: u.org, pipelineId: pipe.id, stageId: pipe.stages[0].id, ownerId: d.ownerId ?? u.sub, teamId: d.teamId ?? ownerTeam } as any });
      await audit(tx, u.org, u.sub, "opportunities.create", id);
    });
    await emit(u.org, "opportunity.created", { entity: "opportunity", id, ownerId: d.ownerId ?? u.sub, teamId: d.teamId ?? ownerTeam, amount: d.amount ?? 0, stage: pipe.stages[0].name }, `opp-${id}-1`);
    res.status(201).json(oppOut(u, await db.opportunity.findFirst({ where: { id }, include: oppInc })));
  }));
  r.patch("/opportunities/:id", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "opportunities", true);
    const p = z.object(oppShape).partial().omit({ pipelineId: true }).extend({ revision: z.number().int().min(1) }).strict().safeParse(req.body); bad(p);
    const { revision, ...d } = p.data!; checkWriteFields(u, "opportunities", d);
    await validateCustom(u.org, "opportunities", d.custom);
    const scope = await writeScope(u, "opportunities");
    await db.$transaction(async (tx) => {
      const n = await tx.opportunity.updateMany({ where: { AND: [{ id: req.params.id }, scope, { revision }] }, data: { ...d, revision: { increment: 1 } } as any });
      if (!n.count) throw (await tx.opportunity.findFirst({ where: { AND: [{ id: req.params.id }, scope] }, select: { id: true } })) ? new HttpError(409, "stale_revision") : new HttpError(404, "not_found");
      await audit(tx, u.org, u.sub, "opportunities.update", req.params.id, { fields: Object.keys(d) });
    });
    res.json(oppOut(u, await db.opportunity.findFirst({ where: { id: req.params.id }, include: oppInc })));
  }));
  r.post("/opportunities/:id/move", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "opportunities", true);
    const p = z.object({ stageId: uuid, revision: z.number().int().min(1).optional() }).strict().safeParse(req.body); bad(p);
    if (!(await db.opportunity.findFirst({ where: { AND: [{ id: req.params.id }, await writeScope(u, "opportunities")] }, select: { id: true } }))) throw new HttpError(404, "not_found");
    res.json(await moveOpportunity({ orgId: u.org, id: req.params.id, stageId: p.data!.stageId, revision: p.data!.revision, actorId: u.sub, depth: 0 }));
  }));
  r.post("/opportunities/:id/members", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "opportunities", true);
    const p = z.object({ userId: uuid }).strict().safeParse(req.body); bad(p);
    const o = await db.opportunity.findFirst({ where: { AND: [{ id: req.params.id }, await writeScope(u, "opportunities")] }, select: { id: true } });
    if (!o) throw new HttpError(404, "not_found");
    const target = await db.user.findFirst({ where: { id: p.data!.userId, orgId: u.org }, select: { role: true } });
    if (!target || !["SALES_REP", "SALES_MANAGER", "ADMIN"].includes(target.role)) throw new HttpError(400, "unknown_user");
    await db.opportunityMember.upsert({ where: { opportunityId_userId: { opportunityId: o.id, userId: p.data!.userId } }, create: { opportunityId: o.id, userId: p.data!.userId, orgId: u.org }, update: {} });
    await audit(db, u.org, u.sub, "opportunities.member_add", o.id, { userId: p.data!.userId });
    res.status(201).json({ ok: true });
  }));

  // ---- sharing (read-only grant to one user) ----
  r.post("/shares", authenticate, ah(async (req, res) => {
    const u = req.user!;
    const p = z.object({ entity: z.enum(["leads", "contacts", "companies", "opportunities"]), recordId: uuid, userId: uuid }).strict().safeParse(req.body); bad(p);
    const e = p.data!.entity as Entity; need(u, e, true);
    const model = ({ leads: db.lead, contacts: db.contact, companies: db.company, opportunities: db.opportunity } as any)[e];
    if (!(await model.findFirst({ where: { AND: [{ id: p.data!.recordId }, await writeScope(u, e)] }, select: { id: true } }))) throw new HttpError(404, "not_found");
    await assertUserInOrg(u.org, p.data!.userId);
    await db.share.upsert({ where: { entity_recordId_userId: { entity: e, recordId: p.data!.recordId, userId: p.data!.userId } }, create: { ...p.data!, orgId: u.org }, update: {} });
    await audit(db, u.org, u.sub, "shares.create", p.data!.recordId, { to: p.data!.userId, entity: e });
    res.status(201).json({ ok: true });
  }));
  r.delete("/shares", authenticate, ah(async (req, res) => {
    const u = req.user!;
    const p = z.object({ entity: z.enum(["leads", "contacts", "companies", "opportunities"]), recordId: uuid, userId: uuid }).safeParse(req.query); bad(p);
    need(u, p.data!.entity as Entity, true);
    if (!isLead(u)) { const mine = await db.share.findFirst({ where: { orgId: u.org, ...p.data! } }); if (!mine) throw new HttpError(404, "not_found"); }
    await db.share.deleteMany({ where: { orgId: u.org, ...p.data! } });
    res.status(204).end();
  }));

  // ---- activities, timeline, tasks ----
  const link = z.object({ leadId: uuid.optional(), contactId: uuid.optional(), opportunityId: uuid.optional() });
  r.post("/activities", authenticate, ah(async (req, res) => {
    const u = req.user!;
    if (!["SALES_REP", "SALES_MANAGER", "ADMIN", "SUPPORT"].includes(u.role)) throw new HttpError(403, "forbidden");
    const p = link.extend({ type: z.enum(["CALL", "EMAIL", "NOTE", "FOLLOWUP"]), subject: z.string().trim().min(1).max(200), body: z.string().max(5000).optional() }).strict().safeParse(req.body); bad(p);
    const d = p.data!;
    if (Number(!!d.leadId) + Number(!!d.contactId) + Number(!!d.opportunityId) !== 1) throw new HttpError(400, "exactly_one_link");
    if (u.role === "SUPPORT" && !d.contactId) throw new HttpError(403, "forbidden"); // support may only log against contacts
    const ok = d.contactId ? db.contact.findFirst({ where: { AND: [{ id: d.contactId }, await readScope(u, "contacts")] }, select: { id: true } })
      : d.leadId ? db.lead.findFirst({ where: { AND: [{ id: d.leadId }, await readScope(u, "leads")] }, select: { id: true } })
      : db.opportunity.findFirst({ where: { AND: [{ id: d.opportunityId }, await writeScope(u, "opportunities")] }, select: { id: true } });
    if (!(await ok)) throw new HttpError(404, "not_found");
    const a = await db.activity.create({ data: { ...d, orgId: u.org, ownerId: u.sub, teamId: u.team } });
    await audit(db, u.org, u.sub, "activities.create", a.id);
    res.status(201).json(a);
  }));
  r.get("/timeline/:entity/:id", authenticate, ah(async (req, res) => {
    const u = req.user!;
    const e = z.enum(["leads", "contacts", "opportunities"]).safeParse(req.params.entity); bad(e);
    need(u, e.data!);
    const model = ({ leads: db.lead, contacts: db.contact, opportunities: db.opportunity } as any)[e.data!];
    if (!(await model.findFirst({ where: { AND: [{ id: req.params.id }, await readScope(u, e.data!)] }, select: { id: true } }))) throw new HttpError(404, "not_found");
    const col = ({ leads: "leadId", contacts: "contactId", opportunities: "opportunityId" } as const)[e.data!];
    const [activities, tasks] = await Promise.all([
      db.activity.findMany({ where: { orgId: u.org, [col]: req.params.id }, orderBy: { createdAt: "desc" }, take: 100 }),
      col === "contactId" || !canRead(u, "tasks") ? [] : db.task.findMany({ where: { orgId: u.org, [col]: req.params.id }, orderBy: { createdAt: "desc" }, take: 100 }),
    ]);
    const items = [...activities.map((a) => ({ kind: "activity", at: a.createdAt, ...a })), ...tasks.map((t) => ({ kind: "task", at: t.createdAt, ...t }))].sort((a, b) => +b.at - +a.at);
    res.json({ data: items });
  }));
  r.get("/tasks", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "tasks");
    const where = { AND: [await readScope(u, "tasks"), ...(req.query.status ? [{ status: String(req.query.status) }] : [])] };
    res.json({ data: await db.task.findMany({ where, orderBy: { createdAt: "desc" }, take: 100 }) });
  }));
  r.post("/tasks", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "tasks", true);
    const p = z.object({ title: z.string().trim().min(1).max(200), dueAt: z.coerce.date().optional(), opportunityId: uuid.optional(), leadId: uuid.optional() }).strict().safeParse(req.body); bad(p);
    if (p.data!.opportunityId && !(await db.opportunity.findFirst({ where: { AND: [{ id: p.data!.opportunityId }, await readScope(u, "opportunities")] }, select: { id: true } }))) throw new HttpError(404, "not_found");
    if (p.data!.leadId && !(await db.lead.findFirst({ where: { AND: [{ id: p.data!.leadId }, await readScope(u, "leads")] }, select: { id: true } }))) throw new HttpError(404, "not_found");
    const t = await db.task.create({ data: { ...p.data!, orgId: u.org, ownerId: u.sub, teamId: u.team } });
    await audit(db, u.org, u.sub, "tasks.create", t.id);
    res.status(201).json(t);
  }));
  r.patch("/tasks/:id", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "tasks", true);
    const p = z.object({ status: z.enum(["OPEN", "DONE"]) }).strict().safeParse(req.body); bad(p);
    const t = await db.task.findFirst({ where: { AND: [{ id: req.params.id }, await writeScope(u, "tasks")] } });
    if (!t) throw new HttpError(404, "not_found");
    if (t.status === "DONE") throw new HttpError(409, "invalid_transition"); // DONE is terminal
    await db.task.update({ where: { id: t.id }, data: { status: p.data!.status } });
    await audit(db, u.org, u.sub, "tasks.update", t.id, { status: p.data!.status });
    res.json({ id: t.id, status: p.data!.status });
  }));

  // ---- custom fields ----
  r.get("/custom-fields", authenticate, ah(async (req, res) => { res.json({ data: await db.customFieldDef.findMany({ where: { orgId: req.user!.org } }) }); }));
  r.post("/custom-fields", authenticate, requireRole("ADMIN"), ah(async (req, res) => {
    const p = z.object({ entity: z.enum(["leads", "contacts", "companies", "opportunities"]), key: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), label: z.string().min(1).max(80), type: z.enum(["text", "number", "boolean"]) }).strict().safeParse(req.body); bad(p);
    try { res.status(201).json(await db.customFieldDef.create({ data: { ...p.data!, orgId: req.user!.org } })); } catch (e) { if (p2002(e)) throw new HttpError(409, "duplicate"); throw e; }
  }));

  // ---- imports (CSV parsed/normalized by FastAPI; commit is idempotent) ----
  const imp = z.object({ entity: z.enum(["leads", "contacts"]), csv: z.string().min(1).max(1_000_000) }).strict();
  type Row = { row: number; status: string; data: Record<string, string>; errors: string[] };
  type Preview = { total: number; counts: Record<string, number>; rows: Row[] };
  async function preview(u: any, entity: "leads" | "contacts", csv: string) {
    const existing = entity === "leads"
      ? (await db.lead.findMany({ where: { orgId: u.org }, select: { name: true, email: true }, take: 5000 }))
      : (await db.contact.findMany({ where: { orgId: u.org }, select: { firstName: true, lastName: true, email: true }, take: 5000 })).map((c) => ({ name: `${c.firstName} ${c.lastName}`, email: c.email }));
    const pv = await intel<Preview>("/v1/import/preview", { entity, csv, existing });
    if (!pv) throw new HttpError(422, "csv_rejected");
    return pv;
  }
  const impRoles = requireRole("SALES_REP", "SALES_MANAGER", "MARKETING", "ADMIN");
  r.post("/imports/preview", authenticate, impRoles, ah(async (req, res) => {
    const p = imp.safeParse(req.body); bad(p);
    res.json(await preview(req.user!, p.data!.entity, p.data!.csv));
  }));
  r.post("/imports/commit", authenticate, impRoles, ah(async (req, res) => {
    const u = req.user!;
    const p = imp.extend({ idempotencyKey: z.string().min(8).max(100) }).strict().safeParse(req.body); bad(p);
    need(u, p.data!.entity, true);
    const prior = await db.importJob.findUnique({ where: { orgId_idemKey: { orgId: u.org, idemKey: p.data!.idempotencyKey } } });
    if (prior) return res.json({ ...prior, replayed: true });
    const pv = await preview(u, p.data!.entity, p.data!.csv);
    const good = pv.rows.filter((x) => x.status === "valid" || x.status === "candidate");
    const base = { orgId: u.org, ownerId: u.sub, teamId: u.team };
    const data = good.map((x) => p.data!.entity === "leads"
      ? { ...base, name: x.data.name, email: x.data.email || null, emailKey: emailKey(x.data.email), phone: x.data.phone || null, source: x.data.source || null, company: x.data.company || null }
      : { ...base, firstName: x.data.firstName, lastName: x.data.lastName, email: x.data.email || null, emailKey: emailKey(x.data.email), phone: x.data.phone || null, title: x.data.title || null });
    try {
      const job = await db.$transaction(async (tx) => {
        // skipDuplicates makes a concurrent/retried commit safe against the (orgId, emailKey) unique key
        const n = p.data!.entity === "leads" ? await tx.lead.createMany({ data: data as any, skipDuplicates: true }) : await tx.contact.createMany({ data: data as any, skipDuplicates: true });
        const j = await tx.importJob.create({ data: { orgId: u.org, userId: u.sub, entity: p.data!.entity, idemKey: p.data!.idempotencyKey, total: pv.total, created: n.count, duplicates: pv.total - pv.counts.invalid - n.count, invalid: pv.counts.invalid, report: pv.rows.filter((x) => x.status !== "valid").slice(0, 200) as any } });
        await audit(tx, u.org, u.sub, "imports.commit", j.id, { created: n.count });
        return j;
      });
      res.status(201).json(job);
    } catch (e) {
      if (p2002(e)) return res.json({ ...(await db.importJob.findUnique({ where: { orgId_idemKey: { orgId: u.org, idemKey: p.data!.idempotencyKey } } })), replayed: true });
      throw e;
    }
  }));

  // ---- automation rules + runs ----
  const ruleShape = z.object({
    name: z.string().trim().min(1).max(120),
    trigger: z.enum(["lead.created", "opportunity.created", "opportunity.stage_changed"]),
    conditions: z.array(z.object({ field: z.string().max(40), op: z.enum(["eq", "neq", "gte", "lte", "in"]), value: z.unknown() })).max(10).default([]),
    action: z.discriminatedUnion("type", [z.object({ type: z.literal("create_task"), title: z.string().min(1).max(200), dueInMs: z.number().int().min(0).max(30 * 864e5).optional() }), z.object({ type: z.literal("set_stage"), stage: z.string().min(1).max(60) })]),
    delayMs: z.number().int().min(0).max(7 * 864e5).default(0),
    enabled: z.boolean().default(true),
  }).strict();
  r.get("/automation/rules", authenticate, ah(async (req, res) => { need(req.user!, "automation"); res.json({ data: await db.automationRule.findMany({ where: { orgId: req.user!.org }, orderBy: { createdAt: "desc" }, take: 100 }) }); }));
  r.post("/automation/rules", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "automation", true);
    const p = ruleShape.safeParse(req.body); bad(p);
    const rule = await db.automationRule.create({ data: { ...p.data!, orgId: u.org, conditions: p.data!.conditions as any } });
    await audit(db, u.org, u.sub, "automation.create", rule.id);
    res.status(201).json(rule);
  }));
  r.patch("/automation/rules/:id", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "automation", true);
    const p = z.object({ enabled: z.boolean() }).strict().safeParse(req.body); bad(p);
    const n = await db.automationRule.updateMany({ where: { id: req.params.id, orgId: u.org }, data: p.data! });
    if (!n.count) throw new HttpError(404, "not_found");
    await audit(db, u.org, u.sub, "automation.update", req.params.id, p.data!);
    res.json({ id: req.params.id, ...p.data! });
  }));
  r.delete("/automation/rules/:id", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "automation", true);
    const n = await db.automationRule.deleteMany({ where: { id: req.params.id, orgId: u.org } });
    if (!n.count) throw new HttpError(404, "not_found");
    res.status(204).end();
  }));
  r.get("/automation/runs", authenticate, ah(async (req, res) => { need(req.user!, "automation"); res.json({ data: await db.automationRun.findMany({ where: { orgId: req.user!.org }, orderBy: { createdAt: "desc" }, take: 100 }) }); }));
  // Controlled recovery for FAILED runs: re-enqueue with a fresh job id; the run row (ruleId,eventKey) keeps it idempotent.
  r.post("/automation/runs/:id/retry", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "automation", true);
    const run = await db.automationRun.findFirst({ where: { id: req.params.id, orgId: u.org } });
    if (!run) throw new HttpError(404, "not_found");
    if (run.status !== "FAILED") throw new HttpError(409, "not_failed");
    const ev = await db.automationRule.findFirst({ where: { id: run.ruleId, orgId: u.org } });
    if (!ev) throw new HttpError(404, "not_found");
    const em = /^opp-(.+)-\d+$/.exec(run.eventKey);
    const opp = em ? await db.opportunity.findFirst({ where: { id: em[1], orgId: u.org }, include: { stage: true } }) : null;
    if (!opp) throw new HttpError(409, "event_unavailable");
    await queue().add("automation", { ruleId: run.ruleId, orgId: u.org, depth: run.depth, eventKey: run.eventKey, payload: { id: opp.id, stage: opp.stage.name, ownerId: opp.ownerId, teamId: opp.teamId, amount: Number(opp.amount) } }, { jobId: `auto-retry-${run.id}-${Date.now()}`, attempts: 3, backoff: { type: "exponential", delay: 500 } });
    res.status(202).json({ queued: true });
  }));

  // ---- dashboard (scoped aggregates; forecast computed by FastAPI) ----
  r.get("/dashboard", authenticate, ah(async (req, res) => {
    const u = req.user!;
    const out: Record<string, unknown> = { role: u.role };
    if (canRead(u, "leads")) { const w = await readScope(u, "leads"); out.leads = { total: await db.lead.count({ where: w }), byStatus: (await db.lead.groupBy({ by: ["status"], where: w, _count: true })).map((g) => ({ status: g.status, count: g._count })) }; }
    if (canRead(u, "contacts")) out.contacts = await db.contact.count({ where: await readScope(u, "contacts") });
    if (canRead(u, "companies")) out.companies = await db.company.count({ where: await readScope(u, "companies") });
    if (canRead(u, "tasks")) out.openTasks = await db.task.count({ where: { AND: [await readScope(u, "tasks"), { status: "OPEN" }] } });
    if (canRead(u, "opportunities")) {
      // Aggregate in the database (no row cap, one grouped query) instead of loading rows: fixes A15.F04/F05.
      const where = await readScope(u, "opportunities");
      const [groups, stages] = await Promise.all([
        db.opportunity.groupBy({ by: ["stageId", "closeDate"], where, _sum: { amount: true }, _count: true }),
        db.stage.findMany({ where: { orgId: u.org } }),
      ]);
      const st = new Map(stages.map((s) => [s.id, s]));
      const byStage = new Map<string, { stage: string; position: number; count: number; amount: number }>();
      const rows: Record<string, unknown>[] = [];
      for (const g of groups) {
        const s = st.get(g.stageId)!;
        const e = byStage.get(s.id) ?? { stage: s.name, position: s.position, count: 0, amount: 0 };
        e.count += g._count; e.amount += Number(g._sum.amount ?? 0); byStage.set(s.id, e);
        if (!s.isWon) rows.push({ amount: String(g._sum.amount ?? 0), probability: s.probability, stage: s.name, status: s.isLost ? "lost" : "open", close_date: g.closeDate?.toISOString().slice(0, 10) ?? null, count: g._count });
      }
      // cycle time needs per-deal dates: won deals only (bounded)
      const won = await db.opportunity.findMany({ where: { AND: [where, { stage: { isWon: true } }] }, select: { amount: true, createdAt: true, updatedAt: true }, take: 5000 });
      for (const o of won) rows.push({ amount: String(o.amount), probability: 100, stage: "Won", status: "won", age_days: Math.max(1, Math.round((+o.updatedAt - +o.createdAt) / 864e5)), count: 1 });
      out.pipeline = [...byStage.values()].sort((a, b) => a.position - b.position);
      out.forecast = await intel("/v1/forecast", { opportunities: rows });
    }
    res.json(out);
  }));

  // ---- analytics (Python): stage conversion from audited moves; lead priority ----
  r.get("/analytics/conversion", authenticate, requireRole("SALES_MANAGER", "ADMIN"), ah(async (req, res) => {
    const u = req.user!;
    const [stages, logs] = await Promise.all([db.stage.findMany({ where: { orgId: u.org } }), db.auditLog.findMany({ where: { orgId: u.org, action: "opportunities.move" }, select: { meta: true }, take: 20000, orderBy: { createdAt: "desc" } })]);
    const moves = logs.map((l) => l.meta as { from?: string; to?: string }).filter((m) => m?.from && m?.to);
    const r2 = await intel("/v1/conversion", { stages: stages.map((s) => ({ name: s.name, position: s.position, is_lost: s.isLost, is_won: s.isWon })), moves });
    if (!r2) throw new HttpError(503, "analytics_unavailable");
    res.json(r2);
  }));
  r.get("/analytics/lead-priority", authenticate, ah(async (req, res) => {
    const u = req.user!; need(u, "leads");
    const leads = await db.lead.findMany({ where: await readScope(u, "leads"), select: { id: true, name: true, score: true, status: true, createdAt: true }, orderBy: { score: "desc" }, take: 2000 });
    const pr = await intel<{ leads: { id: string }[] }>("/v1/priority", { limit: 20, leads: leads.map((l) => ({ id: l.id, score: l.score, status: l.status, age_days: Math.round((Date.now() - +l.createdAt) / 864e5) })) });
    if (!pr) throw new HttpError(503, "analytics_unavailable");
    const nm = new Map(leads.map((l) => [l.id, l.name]));
    res.json({ data: pr.leads.map((l) => ({ ...l, name: nm.get(l.id) })) });
  }));
  return r;
}
