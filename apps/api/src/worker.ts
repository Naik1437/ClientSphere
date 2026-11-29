import http from "node:http";
import { Worker } from "bullmq";
import { db, redis } from "./db.js";
import { QUEUE } from "./queue.js";
import { runAutomation } from "./services.js";
// Idempotent: audit row is keyed by jobId, so retries/duplicates never double-write.
const w = new Worker(QUEUE, async (job) => {
  if (job.name === "automation") return runAutomation(job.data);
  const exists = await db.auditLog.findFirst({ where: { action: "worker.ping", meta: { path: ["jobId"], equals: job.id } } });
  if (!exists) await db.auditLog.create({ data: { orgId: job.data.orgId, action: "worker.ping", meta: { jobId: job.id } } });
  return { ok: true };
}, { connection: redis() as never, concurrency: 2 });
w.on("failed", (j, e) => console.error(JSON.stringify({ level: "error", job: j?.id, msg: e.message })));
const port = Number(process.env.WORKER_HEALTH_PORT ?? 8086);
const srv = http.createServer((_q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ status: w.isRunning() ? "ok" : "down", service: "worker" })); }).listen(port);
const stop = async () => { srv.close(); await w.close(); await db.$disconnect(); process.exit(0); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
