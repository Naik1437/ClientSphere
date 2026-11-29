// Vercel serverless entry (Express). The BullMQ worker is not run here; see docs/DEPLOY_VERCEL.md.
import { createApp } from "../src/app.js";
export default createApp();
