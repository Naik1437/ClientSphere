import { defineConfig } from "vitest/config";
export default defineConfig({ test: { environment: "node", testTimeout: 30000, env: { RATE_MAX: "100000", RATE_LOGIN_MAX: "100000" }, fileParallelism: false, include: ["test/**/*.test.ts"] } });
