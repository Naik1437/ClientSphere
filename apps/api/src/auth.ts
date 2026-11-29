import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { cfg } from "./config.js";

export type Role = "SALES_REP" | "SALES_MANAGER" | "MARKETING" | "SUPPORT" | "ADMIN";
export interface Claims { sub: string; org: string; role: Role; team: string | null }
declare module "express-serve-static-core" { interface Request { user?: Claims; id?: string } }

export const sign = (c: Claims) => jwt.sign(c, cfg.jwt, { expiresIn: "15m" });
export const newRefresh = () => randomBytes(32).toString("hex");
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const verifyPw = (p: string, h: string) => bcrypt.compare(p, h);

export function authenticate(req: Request, res: Response, next: NextFunction) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
  if (!m) return res.status(401).json({ error: { code: "unauthenticated", requestId: req.id } });
  try { req.user = jwt.verify(m[1], cfg.jwt) as unknown as Claims; next(); }
  catch { res.status(401).json({ error: { code: "invalid_token", requestId: req.id } }); }
}
// Deny by default: caller must hold one of the allowed roles.
export const requireRole = (...roles: Role[]) => (req: Request, res: Response, next: NextFunction) =>
  req.user && roles.includes(req.user.role) ? next() : res.status(403).json({ error: { code: "forbidden", requestId: req.id } });
