# ClientSphere

Educational CRM (Next.js + Express + FastAPI + PostgreSQL/Prisma + Redis/BullMQ). Synthetic data only. Phase 1 = foundation.

## Ports
web 3006 · api 4006 · intelligence 8006 · worker health 8086. Postgres and Redis publish **no** host ports.

## Run
```
cp .env.example .env      # then replace placeholder secrets
docker compose up -d --build
curl localhost:4006/ready
```
Migrations + seed run in the `migrate` one-shot service. Seed users: `{rep,manager,marketing,support,admin}@{acme,globex}.example`, password = `SEED_PASSWORD`, login body also needs `org` (`acme`/`globex`).

## Test
- API (needs Postgres+Redis, e.g. via compose): `cd apps/api && npm ci && npm test`
- Intelligence: `cd services/intelligence && pip install -r requirements-dev.txt && pytest`
- Web: `cd apps/web && npm ci && npm run typecheck && npm run build`

## Layout
`apps/web` · `apps/api` (Express, Prisma, worker) · `services/intelligence` (FastAPI) · `docs/DEPLOY_VERCEL.md`

## Foundation design notes
- Tenant isolation: `orgId` comes only from the signed JWT; every query filters by it; users unique per `(orgId, email)`.
- Auth: 15 min access JWT, rotating 7-day refresh tokens stored as SHA-256 hashes, reuse rejected, logout revokes.
- RBAC: deny-by-default `requireRole`. Five roles: SALES_REP, SALES_MANAGER, MARKETING, SUPPORT, ADMIN.
- Limitations: no CRM entities yet (Phase 2+); refresh-token reuse does not yet revoke the whole family; no rate limiting yet.
