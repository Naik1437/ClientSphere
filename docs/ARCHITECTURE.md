# ClientSphere architecture

Synthetic data only. Educational assessment build; not a compliance certification.

## Service boundaries and data ownership

| Service | Port | Owns | Notes |
|---|---|---|---|
| web (Next.js App Router) | 3006 | UI only | Calls the API from the browser; no data of its own |
| api (Express) | 4006 | All business data; the only writer to PostgreSQL | AuthN/Z, validation, transactions, audit |
| intelligence (FastAPI) | 8006 | No data; pure computation | Scoring, forecast (Decimal), conversion, priority, CSV validation. Tenant data is passed in per request |
| worker (BullMQ) | 8086 (health) | Job execution | Reads/writes through the same Prisma schema; idempotent jobs |
| PostgreSQL 16 | private | System of record | No host port |
| Redis 7 (AOF) | private | Queue, rate-limit counters | No host port |

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| W[web :3006]
  B -->|REST /api/v1 + JWT| A[api :4006]
  X[External systems] -->|HMAC webhooks| A
  A --> P[(PostgreSQL)]
  A --> R[(Redis)]
  A -->|HTTP, 3s timeout, 1 retry| I[intelligence :8006]
  A -->|enqueue| R
  K[worker :8086] -->|consume| R
  K --> P
```

## Request / data flow (trace of one journey: move a deal and trigger automation)
1. Browser `POST /api/v1/opportunities/:id/move` with bearer JWT (org, role, team inside the token).
2. API: rate-limit (Redis) -> `authenticate` -> `need(role)` -> write-scope lookup (tenant, team, owner) -> `moveOpportunity`.
3. One DB transaction: optimistic `updateMany(where revision)` + audit row. Stale revision -> 409.
4. After commit: `emit()` finds enabled rules, enqueues BullMQ jobs (`jobId = rule+event`, `delay`, 3 attempts, backoff).
5. Worker: unique `(ruleId,eventKey)` run row makes redelivery a no-op; depth >= 3 => `SKIPPED_LOOP`; action runs (task/stage).
6. Browser reload shows the persisted stage; timeline shows the audit/tasks.

## ER diagram

```mermaid
erDiagram
  Organization ||--o{ Team : has
  Organization ||--o{ User : has
  Team ||--o{ User : groups
  User ||--o{ RefreshToken : owns
  Company ||--o{ ContactCompany : ""
  Contact ||--o{ ContactCompany : ""
  Pipeline ||--o{ Stage : has
  Pipeline ||--o{ Opportunity : ""
  Stage ||--o{ Opportunity : "current stage"
  Company |o--o{ Opportunity : ""
  Contact |o--o{ Opportunity : ""
  Opportunity ||--o{ OpportunityMember : team
  Opportunity ||--o{ Activity : timeline
  Contact ||--o{ Activity : timeline
  Opportunity ||--o{ Task : ""
  AutomationRule ||--o{ AutomationRun : history
```
Also: `Lead`, `Share`, `CustomFieldDef`, `ImportJob`, `AuditLog`, `WebhookEvent`, `Integration` (all carry `orgId`).

## Concurrency and integrity decisions
- Optimistic concurrency: `revision` on leads/contacts/companies/opportunities; PATCH requires it; stale => 409.
- Transactions: every create/update/delete writes its audit row in the same interactive transaction.
- Dedupe: unique `(orgId, emailKey)` / `(orgId, nameKey)`; concurrent duplicate creates yield one row (tested).
- Tenant integrity in the database: composite FKs `(id, orgId)` on contact_company, opportunity_member and stage->pipeline; the DB rejects cross-tenant links even if the API is bypassed (tested). Remaining optional relations (opportunity->company/contact) are enforced in the service layer, because a composite `ON DELETE SET NULL` would null `orgId`.
- Idempotency: imports (`idempotencyKey`), webhooks and sandbox sends (`WebhookEvent` unique key), automation (`jobId` + run unique key).

## Authorization model
Deny by default. Tenant from JWT -> role/entity matrix -> record scope (ADMIN org, MANAGER team+own, REP own/shared/member, MARKETING/SUPPORT org-wide for the entities their role may read) -> field rules (MARKETING never sees/writes contact `phone`; only MANAGER/ADMIN reassign owner/team). Records outside scope return 404, not 403.

## Trade-offs
- Prisma 5 (typed schema, migrations) over raw SQL; some dynamic delegate access in the generic CRUD factory.
- JWT access (15 min) + rotating refresh in DB; refresh-family revocation on reuse is NOT implemented (documented limitation).
- Fixed-window Redis rate limiter (simple, burst at window edge) and it fails open if Redis is down.
- Integrations are sandbox/mocks by design (no real provider is called).
