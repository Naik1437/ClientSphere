import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./specs",
  timeout: 45_000,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: "results.json" }]],
  use: { baseURL: process.env.BASE_URL ?? "http://localhost:3006", headless: true, channel: process.env.PW_CHANNEL || undefined, screenshot: "only-on-failure", trace: "retain-on-failure" },
});
