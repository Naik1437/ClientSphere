# ClientSphere

ClientSphere is an educational multi-tenant CRM covering contacts, companies, leads, opportunities, support and intelligence/analytics workflows (Next.js + Express + FastAPI + PostgreSQL/Prisma + Redis/BullMQ). Use synthetic data only.

## Evaluator verification — 3 December 2026

- **Verified baseline:** [GitHub Actions run 46257969069](https://github.com/Naik1437/ClientSphere/actions/runs/46257969069) passed on commit `14654ba`.
- **Current checks:** [GitHub Actions](https://github.com/Naik1437/ClientSphere/actions).
- Security scans, web build/typecheck, API migrations/seed/tests with PostgreSQL, Redis and intelligence, Python tests and integrated Playwright checks passed.
- The commit has a successful Vercel deployment status. The [GitHub deploy-vercel run](https://github.com/Naik1437/ClientSphere/actions/runs/46258252218) did not execute its deployment step, and a verified full-stack public URL/remote worker is not established here. The deployment plan below is historical preparation, not proof of a live release.
- The application uses sandbox integration adapters; independent review, external provider acceptance and complete assessment coverage remain separate.

## Ports
web 3006 · api 4006 · intelligence 8006 · worker health 8086. Postgres and Redis publish **no** host ports.

## Run
```
cp .env.example .env      # then replace placeholder secrets
docker compose up -d --build
curl localhost:4006/ready
```
Migrations + seed run in the `migrate` one-shot service. Seed users: `{rep,manager,marketing,support,admin}@{acme,globex}.example`, password = `SEED_PASSWORD`, login body also needs `org` (`acme`/`globex`).

## Docs
`docs/ARCHITECTURE.md` (diagrams, ER, trade-offs) · `docs/openapi.yaml` + `docs/ClientSphere.postman_collection.json` (`python scripts/gen_postman.py`) · `docs/INCIDENTS.md` (RCA) · `docs/OPERATIONS.md` · `docs/GIT_WORKFLOW.md` · `docs/DEPLOY_VERCEL.md`

## Test
- API (needs Postgres+Redis, e.g. via compose): `cd apps/api && npm ci && npm test`
- Intelligence: `cd services/intelligence && pip install -r requirements-dev.txt && pytest`
- API with coverage (inside the stack): `docker compose exec -T api npx vitest run --coverage`
- E2E (real browser, needs stack up): `cd tests/e2e && npm ci && npx playwright install chromium && set -a && . ../../.env && npx playwright test` (use `PW_CHANNEL=chrome` to use installed Chrome)
- Ops: `bash scripts/backup_restore_check.sh` · `bash scripts/restart_persistence.sh` · `bash scripts/repro_incidents.sh`
- Web: `cd apps/web && npm ci && npm run typecheck && npm run build`

## Layout
`apps/web` · `apps/api` (Express, Prisma, worker) · `services/intelligence` (FastAPI) · `docs/DEPLOY_VERCEL.md`

## Design notes and remaining limitations
- Tenant isolation: `orgId` comes only from the signed JWT; every query filters by it; users unique per `(orgId, email)`.
- Auth: 15 min access JWT, rotating 7-day refresh tokens stored as SHA-256 hashes, reuse rejected, logout revokes.
- RBAC: deny-by-default `requireRole`. Five roles: SALES_REP, SALES_MANAGER, MARKETING, SUPPORT, ADMIN.
- Integrations (email, calendar, telephony) are **sandbox/mock adapters**; lead capture and telephony webhooks are HMAC-signed, replay-windowed and idempotent.
- Limitations: refresh-token reuse does not yet revoke the whole family; rate limiting is fixed-window and fails open if Redis is down.
