import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Claims, Role } from "./auth.js";
import { db } from "./db.js";

export class HttpError extends Error {
  constructor(public status: number, public code: string, public extra: Record<string, unknown> = {}) { super(code); }
}
// Express 4 does not catch async rejections; wrap handlers.
export const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res, next).catch(next); };

export type Entity = "leads" | "contacts" | "companies" | "opportunities" | "tasks" | "automation";
const R: Role = "SALES_REP", M: Role = "SALES_MANAGER", MK: Role = "MARKETING", S: Role = "SUPPORT", A: Role = "ADMIN";
// Deny by default: an entity/role not listed has no access.
const READ: Record<Entity, Role[]> = {
  leads: [R, M, MK, A], contacts: [R, M, MK, S, A], companies: [R, M, MK, S, A],
  opportunities: [R, M, A], tasks: [R, M, A], automation: [M, A],
};
const WRITE: Record<Entity, Role[]> = {
  leads: [R, M, MK, A], contacts: [R, M, MK, A], companies: [R, M, A],
  opportunities: [R, M, A], tasks: [R, M, A], automation: [M, A],
};
export const canRead = (u: Claims, e: Entity) => READ[e].includes(u.role);
export const canWrite = (u: Claims, e: Entity) => WRITE[e].includes(u.role);
export const isLead = (u: Claims) => u.role === "SALES_MANAGER" || u.role === "ADMIN";
export function need(u: Claims, e: Entity, w = false) {
  if (!(w ? canWrite(u, e) : canRead(u, e))) throw new HttpError(403, "forbidden");
}

type Where = Record<string, unknown>;
// Record visibility. orgId always comes from the token.
//  ADMIN/MARKETING/SUPPORT: whole org (within entities their role may read).
//  MANAGER: own team + own records. REP: own, explicitly shared, or opportunity member.
export async function readScope(u: Claims, e: Entity): Promise<Where> {
  const base = { orgId: u.org };
  if (u.role === "ADMIN" || u.role === "MARKETING" || u.role === "SUPPORT") return base;
  if (u.role === "SALES_MANAGER") return { ...base, OR: [{ ownerId: u.sub }, ...(u.team ? [{ teamId: u.team }] : [])] };
  const shared = await db.share.findMany({ where: { orgId: u.org, entity: e, userId: u.sub }, select: { recordId: true } });
  const or: Where[] = [{ ownerId: u.sub }, { id: { in: shared.map((s) => s.recordId) } }];
  if (e === "opportunities") or.push({ members: { some: { userId: u.sub } } });
  return { ...base, OR: or };
}
// Writes are narrower than reads: a REP edits only records they own (or are a member of); shares are read-only.
export async function writeScope(u: Claims, e: Entity): Promise<Where> {
  if (u.role === "SALES_REP") {
    const or: Where[] = [{ ownerId: u.sub }];
    if (e === "opportunities") or.push({ members: { some: { userId: u.sub } } });
    return { orgId: u.org, OR: or };
  }
  return readScope(u, e);
}

// Field-level restrictions. Reads: omit. Writes: reject.
const HIDDEN_READ: Partial<Record<Role, Partial<Record<Entity, string[]>>>> = { MARKETING: { contacts: ["phone"] } };
export function redact<T extends Record<string, unknown>>(u: Claims, e: Entity, rec: T): T {
  const hide = HIDDEN_READ[u.role]?.[e];
  if (!hide) return rec;
  const copy = { ...rec };
  for (const f of hide) delete copy[f];
  return copy;
}
export function checkWriteFields(u: Claims, e: Entity, body: Record<string, unknown>) {
  const hide = HIDDEN_READ[u.role]?.[e] ?? [];
  for (const f of hide) if (f in body) throw new HttpError(403, "field_forbidden", { field: f });
  if (("ownerId" in body || "teamId" in body) && !isLead(u)) throw new HttpError(403, "field_forbidden", { field: "ownerId/teamId" });
}
export async function assertUserInOrg(orgId: string, userId: string) {
  const u = await db.user.findFirst({ where: { id: userId, orgId }, select: { id: true, teamId: true } });
  if (!u) throw new HttpError(400, "unknown_user");
  return u.teamId; // callers use it so a record's team follows its owner (incident A15.F02)
}
