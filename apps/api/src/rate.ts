import type { NextFunction, Request, Response } from "express";
import { redis } from "./db.js";

// Fixed-window limiter in Redis. Fails open (logs) if Redis is down so an outage does not take the API with it.
export const rateLimit = (name: string, max: () => number, windowSec = 60) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const win = Math.floor(Date.now() / 1000 / windowSec);
      const key = `rl:${name}:${req.ip}:${win}`;
      const n = await redis().incr(key);
      if (n === 1) await redis().expire(key, windowSec + 1);
      if (n > max()) {
        res.setHeader("Retry-After", String(windowSec));
        return res.status(429).json({ error: { code: "rate_limited", requestId: req.id } });
      }
    } catch (e) { console.error(JSON.stringify({ level: "warn", msg: "ratelimit_unavailable", err: String(e) })); }
    next();
  };
export const envInt = (k: string, d: number) => () => Number(process.env[k] ?? d);
