# Vercel Hobby deployment plan (prepared, NOT deployed)

Nothing has been published. Deployment needs the owner's Vercel account, so it is gated on secrets.

| Component | Vercel project (root dir) | Free-tier fit |
|---|---|---|
| Web (Next.js) | `apps/web` | Native. Set `NEXT_PUBLIC_API_URL` to the API project URL. |
| API (Express) | `apps/api` via `api/index.ts` + `vercel.json` | OK as a serverless function (Hobby: 10 s default duration, 4.5 MB body). Prisma needs `binaryTargets` incl. `rhel-openssl-3.0.x` (set). |
| Intelligence (FastAPI) | `services/intelligence` via `api/index.py` | OK as Python function; keep deps small (250 MB unzipped limit). |
| Daemons / worker (BullMQ) | **Not a Vercel process** | Vercel functions cannot run long-lived workers. Hobby cron is once/day max. Use a Vercel Cron that calls a drain endpoint (planned Phase 2), or run the worker elsewhere free. Until then the worker runs only in Docker Compose. |
| Database | Neon Postgres free (Vercel Marketplace) | Use the **pooled** URL for `DATABASE_URL`; add `directUrl` for migrations. |
| Redis | Upstash Redis free (Vercel Marketplace) | Free tier has a daily command cap; BullMQ polls constantly, so use it for cache/queue-add only, not a 24/7 worker. Use `rediss://` TLS URL. |

## Env vars per project
- web: `NEXT_PUBLIC_API_URL`
- api: `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `INTELLIGENCE_URL`, `CORS_ORIGIN`
- intelligence: none yet

## Automation (target < 10 min)
`.github/workflows/deploy-vercel.yml` runs after CI on `main`, deploys the three projects in parallel (`vercel pull/build/deploy --prebuilt`), and no-ops when `VERCEL_TOKEN` is absent. Job timeout: 10 min. Not yet exercised.

## Owner steps (one-time, manual)
1. Create 3 Vercel Hobby projects with the root dirs above; attach Neon + Upstash from the Marketplace.
2. Add repo secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID_WEB`, `VERCEL_PROJECT_ID_API`, `VERCEL_PROJECT_ID_INTEL`.
3. Run migrations once against Neon: `DATABASE_URL=<direct url> npx prisma migrate deploy && npm run seed` (seed password from a secret).

## Caveats
- Hobby is non-commercial use only; fine for this assessment.
- The handbook's "cloud VM, DNS, reverse proxy, backups" (STACK.11, GATE.01) is not satisfied by Vercel alone; flagged for the deployment phase.
