import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { cfg } from "./config.js";
export const db = new PrismaClient();
let r: Redis | undefined;
export const redis = () => (r ??= new Redis(cfg.redisUrl, { maxRetriesPerRequest: null }));
