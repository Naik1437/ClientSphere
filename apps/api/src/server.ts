import { createApp } from "./app.js";
import { db, redis } from "./db.js";
const port = Number(process.env.PORT ?? 4006);
const srv = createApp().listen(port, () => console.log(JSON.stringify({ level: "info", msg: `api listening ${port}` })));
const stop = () => srv.close(async () => { await db.$disconnect(); redis().disconnect(); process.exit(0); });
process.on("SIGTERM", stop); process.on("SIGINT", stop);
