const req = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing env ${k}`); return v; };
export const cfg = {
  get jwt() { return req("JWT_SECRET"); },
  get refresh() { return req("JWT_REFRESH_SECRET"); },
  get redisUrl() { return req("REDIS_URL"); },
  intelligence: process.env.INTELLIGENCE_URL ?? "http://localhost:8006",
  cors: process.env.CORS_ORIGIN ?? "http://localhost:3006",
};
