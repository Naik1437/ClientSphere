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

---
## Phase 3 update (2026-11-29): what is prepared vs. verified

### Daemons (worker)
Vercel Daemons are documented as available on Hobby within monthly Active CPU / Provisioned Memory quotas (https://vercel.com/docs/daemons). Configuration is a top-level `daemons` key in `vercel.json` (`root`, `entrypoint` Dockerfile, `instances` per region). Candidate config for this repo (add to the **api project's** `vercel.json` after confirming the current schema in the docs and your quota):
```json
{ "daemons": { "worker": { "root": "apps/api", "entrypoint": "Dockerfile.worker", "instances": { "iad1": 1 } } } }
```
`apps/api/Dockerfile.worker` exists and is the same code that passed the compose tests. **UNVERIFIED**: no Vercel account/CLI is available here, the exact schema/quota numbers were not confirmed, and a daemon running 24/7 may exceed Hobby's monthly CPU/memory allowance. Fallback that costs nothing: run the worker only in Compose/VM, or use Vercel Cron to drain (not implemented).

### Free-tier data services (must be validated by the owner; nothing was provisioned)
| Need | Candidate | Check before relying on it |
|---|---|---|
| PostgreSQL | Neon free (Vercel Marketplace) | pooled URL for the app + direct URL for `prisma migrate deploy`; storage/compute-hours cap; short point-in-time history only |
| Redis | Upstash free | daily command cap vs BullMQ polling/`drain`; TLS `rediss://`; BullMQ needs `maxRetriesPerRequest: null` (already set) |
| HTTPS | Vercel-managed | automatic on `*.vercel.app` |
| Backups | provider PITR + `scripts/backup_restore_check.sh` (works against any reachable Postgres via `pg_dump`) | retention on free plans |

### 10-minute deployment path
`.github/workflows/deploy-vercel.yml` (3 parallel jobs, `timeout-minutes: 10`, no-op without `VERCEL_TOKEN`). Expected steps: `vercel pull` -> `vercel build --prod` -> `vercel deploy --prebuilt`. Measured time: **not measured** (never run).

### Blocking prerequisites (owner action)
1. GitHub repository + Actions secrets (`VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID_WEB|API|INTEL`).
2. Neon + Upstash created and attached; run `prisma migrate deploy` and the seed once with a secret `SEED_PASSWORD`.
3. Set `WEBHOOK_SECRET`, `JWT_*`, `INTELLIGENCE_URL`, `CORS_ORIGIN`, `NEXT_PUBLIC_API_URL` per project.
4. Confirm Hobby terms (non-commercial use) and Daemons quota.
