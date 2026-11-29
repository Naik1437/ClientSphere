import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

// Integration: real Postgres/Redis/FastAPI and the real worker container (docker compose).
const app = createApp();
const PW = process.env.SEED_PASSWORD!;
const sfx = randomUUID().slice(0, 8);
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
async function tok(role: string, org = "acme") {
  const k = `${role}@${org}`;
  if (!T[k]) {
    const r = await request(app).post("/api/v1/auth/login").send({ email: `${role}@${org}.example`, password: PW, org });
    T[k] = r.body.accessToken; ID[k] = r.body.user.id;
  }
  return T[k];
}
const as = async (role: string, method: "get" | "post" | "patch" | "delete", url: string, body?: object, org = "acme") => {
  const r = request(app)[method](`/api/v1${url}`).set("Authorization", `Bearer ${await tok(role, org)}`);
  return body ? r.send(body) : r;
};
const wait = async <T>(fn: () => Promise<T | undefined | false>, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 400)); }
  throw new Error("timeout waiting for condition");
};
let stages: Record<string, string> = {};

beforeAll(async () => {
  for (const r of ["rep", "rep2", "manager", "marketing", "support", "admin"]) await tok(r);
  await tok("admin", "globex");
  const p = (await as("rep", "get", "/pipelines")).body.data[0];
  stages = Object.fromEntries(p.stages.map((s: { name: string; id: string }) => [s.name, s.id]));
  await as("admin", "post", "/custom-fields", { entity: "contacts", key: `tier_${sfx}`.slice(0, 30), label: "Tier", type: "text" });
});

describe("A02/A03 entities, custom fields, dedupe, concurrency", () => {
  it("validates input and custom fields", async () => {
    expect((await as("rep", "post", "/contacts", { firstName: "" })).status).toBe(400);
    expect((await as("rep", "post", "/contacts", { firstName: "A", lastName: "B", custom: { nope: 1 } })).status).toBe(400);
    const key = `tier_${sfx}`.slice(0, 30);
    expect((await as("rep", "post", "/contacts", { firstName: "A", lastName: "B", custom: { [key]: 5 } })).status).toBe(400); // wrong type
    const ok = await as("rep", "post", "/contacts", { firstName: "Cu", lastName: "Stom", email: `cu-${sfx}@x.test`, custom: { [key]: "gold" } });
    expect(ok.status).toBe(201); expect(ok.body.custom[key]).toBe("gold");
  });

  it("deduplicates by normalized email (case-insensitive), concurrent creates yield one record", async () => {
    const body = { name: "Dupe", email: `Dupe-${sfx}@X.test` };
    const rs = await Promise.all([1, 2, 3].map(() => as("rep", "post", "/leads", body)));
    expect(rs.filter((r) => r.status === 201).length).toBe(1);
    expect(rs.filter((r) => r.status === 409).length).toBe(2);
    expect((await as("rep", "post", "/leads", { name: "d", email: `dupe-${sfx}@x.test` })).status).toBe(409);
  });

  it("rejects stale revisions (optimistic concurrency)", async () => {
    const c = (await as("rep", "post", "/companies", { name: `Co ${sfx}` })).body;
    const a = await as("rep", "patch", `/companies/${c.id}`, { industry: "A", revision: c.revision });
    expect(a.status).toBe(200); expect(a.body.revision).toBe(2);
    expect((await as("rep", "patch", `/companies/${c.id}`, { industry: "B", revision: 1 })).status).toBe(409);
    ID.company = c.id;
  });

  it("many-to-many contact<->company with inverse view, duplicate link rejected", async () => {
    const c2 = (await as("rep", "post", "/companies", { name: `Co2 ${sfx}` })).body;
    const ct = (await as("rep", "post", "/contacts", { firstName: "Multi", lastName: "Co" })).body;
    expect((await as("rep", "post", `/contacts/${ct.id}/companies`, { companyId: ID.company })).status).toBe(201);
    expect((await as("rep", "post", `/contacts/${ct.id}/companies`, { companyId: c2.id })).status).toBe(201);
    expect((await as("rep", "post", `/contacts/${ct.id}/companies`, { companyId: c2.id })).status).toBe(409);
    expect((await as("rep", "get", `/contacts/${ct.id}`)).body.companies.length).toBe(2);
    expect((await as("rep", "get", `/companies/${c2.id}`)).body.contacts[0].contact.id).toBe(ct.id);
    expect((await as("rep", "delete", `/contacts/${ct.id}/companies/${c2.id}`)).status).toBe(204);
    expect((await as("rep", "get", `/contacts/${ct.id}`)).body.companies.length).toBe(1);
  });

  it("paginates and rejects bad query params", async () => {
    const r = await as("manager", "get", "/leads?limit=1&page=1");
    expect(r.body.data.length).toBeLessThanOrEqual(1); expect(r.body.total).toBeGreaterThan(0);
    expect((await as("manager", "get", "/leads?limit=1000")).status).toBe(400);
  });
});

describe("A04 authorization: team, owner, share, field, role", () => {
  let opp: { id: string; revision: number };
  beforeAll(async () => { opp = (await as("rep", "post", "/opportunities", { title: `Deal ${sfx}`, amount: 5000 })).body; });

  it("team/owner visibility and cross-tenant IDOR return 404", async () => {
    expect((await as("rep", "get", `/opportunities/${opp.id}`)).status).toBe(200);
    expect((await as("manager", "get", `/opportunities/${opp.id}`)).status).toBe(200); // same team
    expect((await as("rep2", "get", `/opportunities/${opp.id}`)).status).toBe(404); // other team, not shared
    expect((await as("admin", "get", `/opportunities/${opp.id}`, undefined, "globex")).status).toBe(404); // other tenant
    expect((await as("rep2", "get", "/opportunities")).body.data.some((o: { id: string }) => o.id === opp.id)).toBe(false);
  });

  it("share grants read only; opportunity members get write", async () => {
    expect((await as("rep", "post", "/shares", { entity: "opportunities", recordId: opp.id, userId: ID["rep2@acme"] })).status).toBe(201);
    expect((await as("rep2", "get", `/opportunities/${opp.id}`)).status).toBe(200);
    expect((await as("rep2", "patch", `/opportunities/${opp.id}`, { title: "x", revision: opp.revision })).status).toBe(404); // read-only
    expect((await as("rep2", "post", "/shares", { entity: "opportunities", recordId: opp.id, userId: ID["rep@acme"] })).status).toBe(404);
    expect((await as("rep", "post", `/opportunities/${opp.id}/members`, { userId: ID["rep2@acme"] })).status).toBe(201);
    expect((await as("rep2", "patch", `/opportunities/${opp.id}`, { title: "Member edit", revision: opp.revision })).status).toBe(200);
  });

  it("field restrictions: marketing never sees/writes phone; rep cannot reassign owner", async () => {
    const c = (await as("rep", "post", "/contacts", { firstName: "Ph", lastName: "One", phone: "+15551230000" })).body;
    expect((await as("rep", "get", `/contacts/${c.id}`)).body.phone).toBe("+15551230000");
    const m = await as("marketing", "get", `/contacts/${c.id}`);
    expect(m.status).toBe(200); expect("phone" in m.body).toBe(false);
    expect((await as("marketing", "patch", `/contacts/${c.id}`, { phone: "+1555", revision: c.revision })).status).toBe(403);
    expect((await as("rep", "patch", `/contacts/${c.id}`, { ownerId: ID["rep2@acme"], revision: c.revision })).status).toBe(403);
    expect((await as("manager", "patch", `/contacts/${c.id}`, { ownerId: ID["rep2@acme"], revision: c.revision })).status).toBe(200);
  });

  it("role matrix across the CRM surface (deny by default)", async () => {
    const codes = async (role: string, m: "get" | "post", url: string, b?: object) => (await as(role, m, url, b)).status;
    expect(await codes("support", "get", "/opportunities")).toBe(403);
    expect(await codes("support", "get", "/leads")).toBe(403);
    expect(await codes("support", "get", "/contacts")).toBe(200);
    expect(await codes("support", "post", "/contacts", { firstName: "S", lastName: "S" })).toBe(403);
    expect(await codes("marketing", "get", "/opportunities")).toBe(403);
    expect(await codes("marketing", "post", "/leads", { name: `Mk ${sfx}` })).toBe(201);
    expect(await codes("marketing", "get", "/automation/rules")).toBe(403);
    expect(await codes("rep", "post", "/automation/rules", { name: "x", trigger: "lead.created", action: { type: "create_task", title: "t" } })).toBe(403);
    expect(await codes("rep", "post", "/custom-fields", { entity: "leads", key: "k", label: "k", type: "text" })).toBe(403);
    expect(await codes("admin", "get", "/automation/rules")).toBe(200);
  });

  it("support logs notes against contacts only; timeline is chronological and scoped", async () => {
    const c = (await as("rep", "post", "/contacts", { firstName: "Tl", lastName: "Ine" })).body;
    expect((await as("support", "post", "/activities", { type: "NOTE", subject: "ticket", contactId: c.id })).status).toBe(201);
    expect((await as("support", "post", "/activities", { type: "NOTE", subject: "x", opportunityId: opp.id })).status).toBe(403);
    await as("rep", "post", "/activities", { type: "CALL", subject: "follow up", contactId: c.id });
    const t = (await as("rep", "get", `/timeline/contacts/${c.id}`)).body.data;
    expect(t.map((x: { subject: string }) => x.subject)).toEqual(["follow up", "ticket"]);
    expect((await as("rep2", "get", `/timeline/contacts/${c.id}`)).status).toBe(404);
  });

  it("audit trail records mutations and is admin-only", async () => {
    const a = (await as("admin", "get", "/audit")).body.data.map((x: { action: string }) => x.action);
    expect(a).toContain("contacts.create"); expect(a).toContain("opportunities.create");
    expect((await as("rep", "get", "/audit")).status).toBe(403);
  });
});

describe("A01/A06 pipeline, scoring, dashboard", () => {
  it("allows only explicit stage transitions and persists them", async () => {
    const o = (await as("rep", "post", "/opportunities", { title: `Flow ${sfx}`, amount: 1000 })).body;
    expect((await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages.Proposal })).status).toBe(409); // skip ahead
    const m = await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages.Qualified, revision: o.revision });
    expect(m.status).toBe(200);
    expect((await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages.Qualified, revision: o.revision })).status).toBe(409); // stale
    expect((await as("rep", "get", `/opportunities/${o.id}`)).body.stage.name).toBe("Qualified");
    expect((await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages.Lost })).status).toBe(200);
    expect((await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages.Prospecting })).status).toBe(409); // terminal
    expect((await as("rep2", "post", `/opportunities/${o.id}/move`, { stageId: stages.Won })).status).toBe(404);
  });

  it("scores leads via FastAPI with explainable factors", async () => {
    const l = await as("rep", "post", "/leads", { name: "Scored", email: `sc-${sfx}@x.test`, phone: "+15550001111", source: "referral", company: "Z", engagement: 5 });
    expect(l.status).toBe(201); expect(l.body.score).toBe(80);
    expect(l.body.scoreExplain.map((f: { name: string }) => f.name)).toContain("source");
  });

  it("dashboard is role-scoped and includes a forecast", async () => {
    const d = (await as("manager", "get", "/dashboard")).body;
    expect(d.pipeline.length).toBeGreaterThan(0); expect(Number(d.forecast.weighted_total)).toBeGreaterThan(0);
    const mk = (await as("marketing", "get", "/dashboard")).body;
    expect(mk.pipeline).toBeUndefined(); expect(mk.leads.total).toBeGreaterThan(0);
    const sp = (await as("support", "get", "/dashboard")).body;
    expect(sp.leads).toBeUndefined(); expect(sp.contacts).toBeGreaterThan(0);
  });
});

describe("A05 imports", () => {
  const csv = `name,email,phone\nImp One,imp1-${sfx}@x.test,+15550002222\nBad Email,nope,\nImp Dup,IMP1-${sfx}@x.test,\n,missing@x.test,\n`;
  it("previews with per-row reasons, commits idempotently, never persists invalid rows", async () => {
    const pv = (await as("rep", "post", "/imports/preview", { entity: "leads", csv })).body;
    expect(pv.counts.valid + pv.counts.candidate).toBe(1); // "Imp One" may be flagged as a name candidate on re-runs
    expect(pv.counts).toMatchObject({ invalid: 2, duplicate_in_file: 1 });
    const key = `idem-${sfx}-1`;
    const c1 = await as("rep", "post", "/imports/commit", { entity: "leads", csv, idempotencyKey: key });
    expect(c1.status).toBe(201); expect(c1.body.created).toBe(1);
    const c2 = await as("rep", "post", "/imports/commit", { entity: "leads", csv, idempotencyKey: key });
    expect(c2.body.replayed).toBe(true);
    const c3 = await as("rep", "post", "/imports/commit", { entity: "leads", csv, idempotencyKey: `idem-${sfx}-2` }); // new key, same data
    expect(c3.body.created).toBe(0);
    const found = (await as("rep", "get", `/leads?q=imp1-${sfx}`)).body;
    expect(found.total).toBe(1);
    expect((await as("rep", "get", "/leads?q=nope")).body.total).toBe(0);
  });
  it("rejects malformed CSV and unauthorised roles", async () => {
    expect((await as("rep", "post", "/imports/preview", { entity: "leads", csv: "foo\n1\n" })).status).toBe(422);
    expect((await as("support", "post", "/imports/preview", { entity: "contacts", csv })).status).toBe(403);
  });
});

describe("A07 automation: delay, retry, idempotency, loop prevention (real worker)", () => {
  it("runs a delayed create_task action through BullMQ exactly once", async () => {
    const rule = (await as("admin", "post", "/automation/rules", { name: `delay ${sfx}`, trigger: "opportunity.stage_changed", conditions: [{ field: "stage", op: "eq", value: "Negotiation" }, { field: "amount", op: "eq", value: 4242 }], action: { type: "create_task", title: `Follow up ${sfx}` }, delayMs: 1500 })).body;
    const o = (await as("rep", "post", "/opportunities", { title: `Auto ${sfx}`, amount: 4242 })).body;
    let rev = o.revision;
    for (const s of ["Qualified", "Proposal", "Negotiation"]) { const m = await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages[s], revision: rev }); expect(m.status).toBe(200); rev = m.body.revision; }
    const t0 = Date.now();
    expect((await as("rep", "get", "/tasks")).body.data.filter((t: { title: string }) => t.title === `Follow up ${sfx}`).length).toBe(0); // not yet: delayed
    const task = await wait(async () => (await as("rep", "get", "/tasks")).body.data.find((t: { title: string }) => t.title === `Follow up ${sfx}`));
    expect(Date.now() - t0).toBeGreaterThan(500);
    expect(task.source.startsWith("automation:")).toBe(true);
    await new Promise((r) => setTimeout(r, 1500));
    expect((await as("rep", "get", "/tasks")).body.data.filter((t: { title: string }) => t.title === `Follow up ${sfx}`).length).toBe(1);
    const runs = (await as("admin", "get", "/automation/runs")).body.data.filter((r: { ruleId: string }) => r.ruleId === rule.id);
    expect(runs.map((r: { status: string }) => r.status)).toEqual(["DONE"]);
    // task lifecycle: OPEN -> DONE, DONE is terminal
    expect((await as("rep", "patch", `/tasks/${task.id}`, { status: "DONE" })).status).toBe(200);
    expect((await as("rep", "patch", `/tasks/${task.id}`, { status: "OPEN" })).status).toBe(409);
  });

  it("disabled rules do not fire", async () => {
    const rule = (await as("admin", "post", "/automation/rules", { name: `off ${sfx}`, trigger: "lead.created", action: { type: "create_task", title: "never" }, enabled: false })).body;
    await as("rep", "post", "/leads", { name: "Off lead" });
    await new Promise((r) => setTimeout(r, 1200));
    expect((await as("admin", "get", "/automation/runs")).body.data.some((r: { ruleId: string }) => r.ruleId === rule.id)).toBe(false);
  });

  it("stops an A->B->A->B automation loop at max depth", async () => {
    const mk = (n: string, from: string, to: string) => as("admin", "post", "/automation/rules", { name: `${n} ${sfx}`, trigger: "opportunity.stage_changed", conditions: [{ field: "stage", op: "eq", value: from }, { field: "amount", op: "eq", value: 777 }], action: { type: "set_stage", stage: to } });
    const r1 = (await mk("pp1", "Proposal", "Qualified")).body, r2 = (await mk("pp2", "Qualified", "Proposal")).body;
    const o = (await as("rep", "post", "/opportunities", { title: `Loop ${sfx}`, amount: 777 })).body;
    await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages.Qualified }); // triggers pp2 -> Proposal -> pp1 -> Qualified ...
    const runs = await wait(async () => {
      const rs = (await as("admin", "get", "/automation/runs")).body.data.filter((r: { ruleId: string }) => [r1.id, r2.id].includes(r.ruleId));
      return rs.some((r: { status: string }) => r.status === "SKIPPED_LOOP") && rs;
    }, 20000);
    expect(runs.length).toBeLessThanOrEqual(4);
    expect(Math.max(...runs.map((r: { depth: number }) => r.depth))).toBe(3);
    await new Promise((r) => setTimeout(r, 1500));
    const again = (await as("admin", "get", "/automation/runs")).body.data.filter((r: { ruleId: string }) => [r1.id, r2.id].includes(r.ruleId));
    expect(again.length).toBe(runs.length); // loop actually stopped
    await as("admin", "patch", `/automation/rules/${r1.id}`, { enabled: false }); await as("admin", "patch", `/automation/rules/${r2.id}`, { enabled: false });
  });

  it("validates rules", async () => {
    expect((await as("admin", "post", "/automation/rules", { name: "x", trigger: "bad", action: { type: "create_task", title: "t" } })).status).toBe(400);
    expect((await as("admin", "post", "/automation/rules", { name: "x", trigger: "lead.created", action: { type: "delete_everything" } })).status).toBe(400);
  });
});

describe("rate limiting", () => {
  it("returns 429 with Retry-After once the login limit is exceeded", async () => {
    const prev = process.env.RATE_LOGIN_MAX; process.env.RATE_LOGIN_MAX = "3";
    const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.9`;
    const codes: number[] = [];
    let last: request.Response | undefined;
    for (let i = 0; i < 5; i++) { last = await request(app).post("/api/v1/auth/login").set("X-Forwarded-For", ip).send({ email: "a@b.co", password: "x", org: "acme" }); codes.push(last.status); }
    process.env.RATE_LOGIN_MAX = prev;
    expect(codes).toEqual([401, 401, 401, 429, 429]);
    expect(last!.headers["retry-after"]).toBeDefined();
  });
});
