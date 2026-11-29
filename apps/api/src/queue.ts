import { Queue } from "bullmq";
import { redis } from "./db.js";
export const QUEUE = "foundation";
let q: Queue | undefined;
export const queue = () => (q ??= new Queue(QUEUE, { connection: redis() as never }));
