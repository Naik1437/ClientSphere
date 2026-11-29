import { randomUUID } from "node:crypto";
import { UnrecoverableError } from "bullmq";
import { cfg } from "./config.js";
import { db } from "./db.js";
import { HttpError } from "./policy.js";
import { queue } from "./queue.js";

export const MAX_AUTOMATION_DEPTH = 3;
export const norm = (s?: string | null) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
export const emailKey = (e?: string | null) => (e && norm(e) ? norm(e) : null);

export async function intel<T>(path: string, body: unknown, retries = 1): Promise<T | null> {
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetch(`${cfg.intelligence}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
      if (r.ok) return (await r.json()) as T;
      if (r.status < 500) return null; // client error: do not retry
    } catch { /* retry */ }
  }
  return null;
}

// ---- automation --------------------------------------------------------
type Cond = { field: string; op: "eq" | "neq" | "gte" | "lte" | "in"; value: unknown };
export function matches(conds: Cond[], p: Record<string, unknown>) {
  return conds.every((c) => {
    const v = p[c.field];
    switch (c.op) {
      case "eq": return v === c.value;
      case "neq": return v !== c.value;
      case "gte": return Number(v) >= Number(c.value);
      case "lte": return Number(v) <= Number(c.value);
      case "in": return Array.isArray(c.value) && c.value.includes(v);
    }
  });
}
// Best effort: a queue outage must not fail the user's write (logged; rule can be re-run via retry endpoint).
export async function emit(orgId: string, trigger: string, payload: Record<string, unknown>, eventKey: string, depth = 0) {
  try {
    const rules = await db.automationRule.findMany({ where: { orgId, trigger, enabled: true } });
    for (const r of rules) {
      if (!matches(r.conditions as Cond[], payload)) continue;
      await queue().add("automation", { ruleId: r.id, orgId, payload, depth, eventKey }, {
        jobId: `auto-${r.id}-${eventKey}`, delay: r.delayMs, attempts: 3, backoff: { type: "exponential", delay: 500 }, removeOnComplete: 1000,
      });
    }
  } catch (e) { console.error(JSON.stringify({ level: "error", msg: "emit_failed", trigger, err: String(e) })); }
}

export async function audit(tx: Pick<typeof db, "auditLog">, orgId: string, userId: string | null, action: string, entity: string, meta: object = {}) {
  await tx.auditLog.create({ data: { orgId, userId, action, entity, meta } });
}

// Explicit transitions: adjacent stage (either direction) or Lost from anywhere; Won/Lost are terminal.
export async function moveOpportunity(o: { orgId: string; id: string; stageId: string; revision?: number; actorId: string | null; depth: number }) {
  const opp = await db.opportunity.findFirst({ where: { id: o.id, orgId: o.orgId }, include: { stage: true } });
  if (!opp) throw new HttpError(404, "not_found");
  const target = await db.stage.findFirst({ where: { id: o.stageId, orgId: o.orgId, pipelineId: opp.pipelineId } });
  if (!target) throw new HttpError(400, "unknown_stage");
  if (o.revision !== undefined && o.revision !== opp.revision) throw new HttpError(409, "stale_revision");
  const cur = opp.stage;
  if (cur.isWon || cur.isLost) throw new HttpError(409, "terminal_stage");
  if (!(target.isLost || Math.abs(target.position - cur.position) === 1)) throw new HttpError(409, "invalid_transition", { from: cur.name, to: target.name });
  const rev = await db.$transaction(async (tx) => {
    const r = await tx.opportunity.updateMany({ where: { id: opp.id, orgId: o.orgId, revision: opp.revision }, data: { stageId: target.id, revision: { increment: 1 } } });
    if (r.count === 0) throw new HttpError(409, "stale_revision");
    await audit(tx, o.orgId, o.actorId, "opportunities.move", opp.id, { from: cur.name, to: target.name });
    return opp.revision + 1;
  });
  await emit(o.orgId, "opportunity.stage_changed", { entity: "opportunity", id: opp.id, stage: target.name, from: cur.name, amount: Number(opp.amount), ownerId: opp.ownerId, teamId: opp.teamId }, `opp-${opp.id}-${rev}`, o.depth);
  return { id: opp.id, stageId: target.id, stage: target.name, revision: rev };
}

type Action = { type: "create_task"; title: string; dueInMs?: number } | { type: "set_stage"; stage: string };
export async function runAutomation(d: { ruleId: string; orgId: string; payload: Record<string, any>; depth: number; eventKey: string }) {
  const rule = await db.automationRule.findFirst({ where: { id: d.ruleId, orgId: d.orgId } });
  if (!rule || !rule.enabled) return "skipped";
  const key = { ruleId_eventKey: { ruleId: rule.id, eventKey: d.eventKey } };
  const prev = await db.automationRun.findUnique({ where: key });
  if (prev && (prev.status === "DONE" || prev.status === "SKIPPED_LOOP")) return prev.status; // duplicate delivery
  if (d.depth >= MAX_AUTOMATION_DEPTH) {
    await db.automationRun.upsert({ where: key, create: { orgId: d.orgId, ruleId: rule.id, eventKey: d.eventKey, status: "SKIPPED_LOOP", depth: d.depth, error: "max automation depth reached" }, update: { status: "SKIPPED_LOOP" } });
    return "SKIPPED_LOOP";
  }
  const run = await db.automationRun.upsert({ where: key, create: { orgId: d.orgId, ruleId: rule.id, eventKey: d.eventKey, status: "RUNNING", depth: d.depth }, update: { status: "RUNNING", error: null } });
  try {
    const a = rule.action as Action;
    const p = d.payload;
    if (a.type === "create_task") {
      const source = `automation:${run.id}`;
      if (!(await db.task.findFirst({ where: { orgId: d.orgId, source }, select: { id: true } })))
        await db.task.create({ data: { id: randomUUID(), orgId: d.orgId, ownerId: String(p.ownerId), teamId: (p.teamId as string) ?? null, title: a.title, source, ...(p.entity === "lead" ? { leadId: p.id as string } : { opportunityId: p.id as string }), dueAt: a.dueInMs ? new Date(Date.now() + a.dueInMs) : null } });
    } else if (a.type === "set_stage") {
      if (p.entity === "lead") throw new UnrecoverableError("set_stage is only valid for opportunity triggers"); // permanent: do not retry
      const opp = await db.opportunity.findFirst({ where: { id: p.id, orgId: d.orgId } });
      if (!opp) throw new Error("opportunity gone");
      const st = await db.stage.findFirst({ where: { pipelineId: opp.pipelineId, name: a.stage } });
      if (!st) throw new UnrecoverableError("stage not found");
      if (opp.stageId !== st.id) await moveOpportunity({ orgId: d.orgId, id: opp.id, stageId: st.id, actorId: null, depth: d.depth + 1 });
    }
    await db.automationRun.update({ where: { id: run.id }, data: { status: "DONE" } });
    return "DONE";
  } catch (e) {
    await db.automationRun.update({ where: { id: run.id }, data: { status: "FAILED", error: String((e as Error).message).slice(0, 300) } });
    throw e; // BullMQ retries with backoff
  }
}
