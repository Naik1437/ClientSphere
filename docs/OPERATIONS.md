# Operations: HTTPS, backups, rollback, monitoring

## HTTPS and reverse proxy (A14.F02)
`deploy/Caddyfile` terminates TLS for `app.<domain>` (web) and `api.<domain>` (API) and is the only public listener in a VM deployment (Caddy obtains Let's Encrypt certificates automatically). **Not verified**: no domain/DNS or VM is available to this project (see BLOCKED list). On Vercel, HTTPS is provided by the platform.

## Private data stores (A14.F03)
Compose publishes no host port for PostgreSQL/Redis and puts them on an `internal` network (verified: host ports 5432/6379 closed). In production use provider-private networking or allow-listing; never expose them publicly.

## Backups and restore (A14.F04)
`bash scripts/backup_restore_check.sh` runs `pg_dump -Fc`, restores into a scratch database, compares row counts of seven core tables, then drops the scratch database. Last run: 2026-11-29, all counts matched, `RESTORE VALIDATED`. Schedule it from cron on a VM, or use the provider's point-in-time backups (Neon free tier provides short-window history; verify retention for your plan). Keep dumps out of git (`backups/` is ignored) and encrypt off-host copies.

## Restart behaviour
`bash scripts/restart_persistence.sh` restarts worker + Redis + Postgres with a delayed (25 s) automation job pending; the job still ran exactly once after recovery (Redis AOF + BullMQ).

## Logs and metrics (A14.F05)
JSON logs with `reqId`; every response carries `x-request-id`. `GET /metrics` exposes Prometheus text (`http_requests_total`, duration sum/count, uptime); set `METRICS_TOKEN` to require a bearer. Secrets, passwords and tokens are never logged (only method, path, status, latency).

## Rollback (A11.F05)
Images are published as `ghcr.io/<owner>/clientsphere-{api,web,intelligence}:<git-sha>` by `.github/workflows/release.yml`. Roll back by redeploying the previous SHA tag (VM: `IMAGE_TAG=<sha> docker compose up -d`; Vercel: promote the previous deployment). Migrations are forward-only and additive; roll forward with a corrective migration rather than editing history. Not exercised against a real environment.

## Configurable integrations (A14.F06)
`WEBHOOK_SECRET` (per-tenant HMAC keys derive from it), `INTELLIGENCE_URL`, `CORS_ORIGIN`, `METRICS_TOKEN`, `RATE_MAX`, `RATE_LOGIN_MAX` are environment-driven; no secrets are committed (`.env.example` only).
