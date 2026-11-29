import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { db } from "../src/db.js";
import { sign } from "../src/integrations.js";

const app = createApp();
const PW = process.env.SEED_PASSWORD!;
const sfx = randomUUID().slice(0, 8);
const T: Record<string, string> = {}, ID: Record<string, string> = {}, ORG: Record<string, string> = {};
async function tok(role: string, org = "acme") {
  const k = `${role}@${org}`;
  if (!T[k]) {
    const r = await request(app).post("/api/v1/auth/login").send({ email: `${role}@${org}.example`, password: PW, org });
    T[k] = r.body.accessToken; ID[k] = r.body.user.id;
    ORG[org] = JSON.parse(Buffer.from(T[k].split(".")[1], "base64url").toString()).org;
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
const hook = (path: string, body: object, org: string, opts: { ts?: string; badSig?: boolean } = {}) => {
  const raw = JSON.stringify(body), ts = opts.ts ?? String(Math.floor(Date.now() / 1000));
  const sig = opts.badSig ? "0".repeat(64) : sign(org, ts, raw);
  return request(app).post(`/api/v1${path}/${org}`).set("content-type", "application/json").set("x-timestamp", ts).set("x-signature", sig).send(raw);
};

beforeAll(async () => { for (const r of ["rep", "rep2", "manager", "marketing", "support", "admin"]) await tok(r); await tok("admin", "globex"); });

describe("tenant composite foreign keys (A03.F01)", () => {
  it("database rejects a cross-tenant contact<->company link even when the API is bypassed", async () => {
    const c = (await as("rep", "post", "/contacts", { firstName: "X", lastName: "T" })).body;
    const g = (await as("admin", "post", "/companies", { name: `Globex Co ${sfx}` }, "globex")).body;
    await expect(db.contactCompany.create({ data: { contactId: c.id, companyId: g.id, orgId: ORG.acme } })).rejects.toThrow(/Foreign key/i);
    expect((await as("rep", "post", `/contacts/${c.id}/companies`, { companyId: g.id })).status).toBe(404);
  });
  it("UI-facing link/unlink flow: link, list, unlink", async () => {
    const c = (await as("rep", "post", "/contacts", { firstName: "L", lastName: "K" })).body;
    const co = (await as("rep", "post", "/companies", { name: `Link Co ${sfx}` })).body;
    expect((await as("rep", "post", `/contacts/${c.id}/companies`, { companyId: co.id, role: "Buyer" })).status).toBe(201);
    expect((await as("rep", "get", `/contacts/${c.id}`)).body.companies[0].role).toBe("Buyer");
    expect((await as("rep", "delete", `/contacts/${c.id}/companies/${co.id}`)).status).toBe(204);
    expect((await as("rep", "delete", `/contacts/${c.id}`)).status).toBe(204); // delete route now covered
    expect((await as("rep", "get", `/contacts/${c.id}`)).status).toBe(404);
  });
});

describe("A15 incident regressions", () => {
  it("INC1 import without email is not duplicated by a re-import under a new key", async () => {
    const csv = `name\nNoEmail ${sfx}\n`;
    for (const k of [1, 2, 3]) await as("rep", "post", "/imports/commit", { entity: "leads", csv, idempotencyKey: `inc1-${sfx}-${k}` });
    expect((await as("rep", "get", `/leads?q=NoEmail ${sfx}`)).body.total).toBe(1);
  });
  it("INC2 a record's team follows its owner on create and reassignment", async () => {
    const l = (await as("manager", "post", "/leads", { name: `Assigned ${sfx}`, ownerId: ID["rep2@acme"] })).body;
    const rep2 = await db.user.findUnique({ where: { id: ID["rep2@acme"] } });
    expect(l.teamId).toBe(rep2!.teamId);
    const own = (await as("rep", "post", "/leads", { name: `Own ${sfx}` })).body;
    const moved = (await as("manager", "patch", `/leads/${own.id}`, { ownerId: ID["rep2@acme"], revision: own.revision })).body;
    expect(moved.teamId).toBe(rep2!.teamId);
  });
  it("INC3 lead.created automation completes (task linked to the lead, not an opportunity)", async () => {
    const rule = (await as("admin", "post", "/automation/rules", { name: `lead task ${sfx}`, trigger: "lead.created", conditions: [{ field: "source", op: "eq", value: `src-${sfx}` }], action: { type: "create_task", title: `Call ${sfx}` } })).body;
    const lead = (await as("rep", "post", "/leads", { name: `Auto ${sfx}`, source: `src-${sfx}` })).body;
    const task = await wait(async () => (await as("rep", "get", "/tasks")).body.data.find((t: { title: string }) => t.title === `Call ${sfx}`));
    expect(task.leadId).toBe(lead.id); expect(task.opportunityId).toBeNull();
    const runs = (await as("admin", "get", "/automation/runs")).body.data.filter((r: { ruleId: string }) => r.ruleId === rule.id);
    expect(runs.map((r: { status: string }) => r.status)).toEqual(["DONE"]);
    await as("admin", "patch", `/automation/rules/${rule.id}`, { enabled: false });
  });
  it("INC3b permanent failures are recorded as FAILED without retries and cannot be blindly retried", async () => {
    const rule = (await as("admin", "post", "/automation/rules", { name: `bad ${sfx}`, trigger: "lead.created", conditions: [{ field: "source", op: "eq", value: `bad-${sfx}` }], action: { type: "set_stage", stage: "Won" } })).body;
    await as("rep", "post", "/leads", { name: `Bad ${sfx}`, source: `bad-${sfx}` });
    const run = await wait(async () => (await as("admin", "get", "/automation/runs")).body.data.find((r: { ruleId: string; status: string }) => r.ruleId === rule.id && r.status === "FAILED"));
    expect(run.error).toMatch(/only valid for opportunity/);
    expect((await as("admin", "post", `/automation/runs/${run.id}/retry`)).status).toBe(409); // event is a lead: not retryable
    await as("admin", "patch", `/automation/rules/${rule.id}`, { enabled: false });
  });
  describe("INC4/INC5 forecast and reporting at volume", () => {
    let created = 0;
    beforeAll(async () => {
      const pipe = await db.pipeline.findFirstOrThrow({ where: { orgId: ORG.acme }, include: { stages: true } });
      const st = pipe.stages.find((s) => s.name === "Prospecting")!;
      const before = await db.opportunity.count({ where: { orgId: ORG.acme, stage: { isWon: false, isLost: false } } });
      created = 1100;
      await db.opportunity.createMany({ data: Array.from({ length: created }, (_, i) => ({ orgId: ORG.acme, ownerId: ID["rep@acme"], pipelineId: pipe.id, stageId: st.id, title: `BULK-${sfx}-${i}`, amount: 100.1 })) });
      expect(before).toBeGreaterThanOrEqual(0);
    });
    afterAll(async () => { await db.opportunity.deleteMany({ where: { title: { startsWith: `BULK-${sfx}` } } }); });
    it("counts every open opportunity (no silent 1000-row cap) with exact decimals, quickly", async () => {
      const real = await db.opportunity.count({ where: { orgId: ORG.acme, stage: { isWon: false, isLost: false } } });
      const t0 = Date.now();
      const d = (await as("admin", "get", "/dashboard")).body;
      const ms = Date.now() - t0;
      expect(d.forecast.open_count).toBe(real);
      expect(real).toBeGreaterThanOrEqual(1100);
      expect(d.forecast.open_total).toMatch(/^\d+\.\d{2}$/);
      expect(ms).toBeLessThan(2000);
      console.log(`BENCH dashboard open=${real} ms=${ms}`);
    });
  });
});

describe("A06 analytics", () => {
  it("lead priority ranks by explainable priority; conversion uses audited moves", async () => {
    await as("rep", "post", "/leads", { name: `Hot ${sfx}`, email: `hot-${sfx}@x.test`, phone: "+15550009999", company: "Z", source: "referral", engagement: 10 });
    const p = (await as("rep", "get", "/analytics/lead-priority")).body.data;
    expect(p.length).toBeGreaterThan(0);
    expect(p.map((x: { priority: number }) => x.priority)).toEqual([...p.map((x: { priority: number }) => x.priority)].sort((a, b) => b - a));
    expect(p[0].explain).toBeDefined();
    const o = (await as("rep", "post", "/opportunities", { title: `Conv ${sfx}`, amount: 10 })).body;
    const stages = Object.fromEntries((await as("rep", "get", "/pipelines")).body.data[0].stages.map((s: { name: string; id: string }) => [s.name, s.id]));
    await as("rep", "post", `/opportunities/${o.id}/move`, { stageId: stages.Qualified });
    const c = (await as("manager", "get", "/analytics/conversion")).body;
    const pros = c.stages.find((s: { stage: string }) => s.stage === "Prospecting");
    expect(pros.advanced).toBeGreaterThan(0); expect(pros.conversion).toBeGreaterThan(0);
    expect((await as("rep", "get", "/analytics/conversion")).status).toBe(403);
  });
});

describe("A08 integrations", () => {
  it("lead capture: signed, idempotent, consent-required, replay-safe", async () => {
    const org = ORG.acme, ev = `evt-${sfx}-1`;
    const body = { eventId: ev, name: `Captured ${sfx}`, email: `cap-${sfx}@x.test`, consent: true, source: "landing" };
    const ok = await hook("/integrations/lead-capture", body, org);
    expect(ok.status).toBe(201);
    expect((await hook("/integrations/lead-capture", body, org)).body.duplicate).toBe(true); // duplicate delivery
    expect((await hook("/integrations/lead-capture", { ...body, eventId: `evt-${sfx}-2` }, org)).body.duplicate).toBe(true); // same email -> no second lead
    expect((await hook("/integrations/lead-capture", { ...body, eventId: `evt-${sfx}-3` }, org, { badSig: true })).status).toBe(401);
    expect((await hook("/integrations/lead-capture", { ...body, eventId: `evt-${sfx}-4` }, org, { ts: String(Math.floor(Date.now() / 1000) - 3600) })).status).toBe(401);
    expect((await hook("/integrations/lead-capture", { ...body, eventId: `evt-${sfx}-5`, consent: false }, org)).status).toBe(422);
    expect((await hook("/integrations/lead-capture", { ...body, eventId: `evt-${sfx}-6`, extra: 1 }, org)).status).toBe(400);
    const raw = JSON.stringify({ ...body, eventId: `evt-${sfx}-7` }), ts = String(Math.floor(Date.now() / 1000));
    const cross = await request(app).post(`/api/v1/integrations/lead-capture/${ORG.globex}`).set("content-type", "application/json").set("x-timestamp", ts).set("x-signature", sign(ORG.acme, ts, raw)).send(raw);
    expect(cross.status).toBe(401); // a signature for one tenant never works for another
    const l = await db.lead.findFirst({ where: { orgId: org, emailKey: `cap-${sfx}@x.test` } });
    expect(l!.consent).toBe(true); expect(l!.consentAt).not.toBeNull();
    expect(await db.lead.count({ where: { orgId: ORG.globex, emailKey: `cap-${sfx}@x.test` } })).toBe(0);
  });
  it("telephony webhook matches contact by phone and logs a call; unknown numbers are recorded as unmatched", async () => {
    const phone = `+1555${Math.floor(1000000 + Math.random() * 8999999)}`;
    const c = (await as("rep", "post", "/contacts", { firstName: "Tel", lastName: "E", phone })).body;
    const r = await hook("/integrations/telephony/webhook", { eventId: `tel-${sfx}-1`, from: phone, direction: "inbound", durationSec: 42 }, ORG.acme);
    expect(r.status).toBe(201);
    expect((await as("rep", "get", `/timeline/contacts/${c.id}`)).body.data[0].subject).toMatch(/inbound call \(42s\)/);
    expect((await hook("/integrations/telephony/webhook", { eventId: `tel-${sfx}-1`, from: phone, direction: "inbound", durationSec: 42 }, ORG.acme)).body.duplicate).toBe(true);
    expect((await hook("/integrations/telephony/webhook", { eventId: `tel-${sfx}-2`, from: "+19990000000", direction: "inbound", durationSec: 1 }, ORG.acme)).status).toBe(202);
  });
  it("email sandbox requires consent and is idempotent; calendar sandbox creates a due task; status endpoint", async () => {
    const c = (await as("rep", "post", "/contacts", { firstName: "Em", lastName: "Ail", email: `em-${sfx}@x.test` })).body;
    const send = (key: string) => as("rep", "post", "/integrations/email/send", { contactId: c.id, subject: "Hi", body: "Hello", idempotencyKey: key });
    expect((await send(`mail-${sfx}-1`)).status).toBe(409); // no consent
    expect((await as("rep", "patch", `/contacts/${c.id}`, { consentEmail: true, revision: c.revision })).status).toBe(200);
    const first = await send(`mail-${sfx}-2`);
    expect(first.status).toBe(201); expect(first.body.sandbox).toBe(true);
    expect((await send(`mail-${sfx}-2`)).body.duplicate).toBe(true);
    const tl = (await as("rep", "get", `/timeline/contacts/${c.id}`)).body.data.filter((x: { type: string }) => x.type === "EMAIL");
    expect(tl.length).toBe(1);
    const o = (await as("rep", "post", "/opportunities", { title: `Cal ${sfx}` })).body;
    const cal = await as("rep", "post", "/integrations/calendar/events", { opportunityId: o.id, title: "Demo", startsAt: new Date(Date.now() + 864e5).toISOString(), idempotencyKey: `cal-${sfx}-1` });
    expect(cal.status).toBe(201);
    expect((await as("rep2", "post", "/integrations/calendar/events", { opportunityId: o.id, title: "x", startsAt: new Date().toISOString(), idempotencyKey: `cal-${sfx}-2` })).status).toBe(404);
    expect((await as("support", "post", "/integrations/email/send", { contactId: c.id, subject: "s", body: "b", idempotencyKey: `mail-${sfx}-3` })).status).toBe(403);
    const st = (await as("admin", "get", "/integrations")).body;
    expect(st.data.map((x: { kind: string }) => x.kind)).toEqual(["email", "calendar", "telephony", "lead-capture"]);
    expect(st.data.find((x: { kind: string }) => x.kind === "email").status).toBe("ACTIVE");
    expect((await as("rep", "get", "/integrations")).status).toBe(403);
  });
});

describe("A14 observability and security headers", () => {
  it("exposes metrics and hardening headers; errors do not leak internals", async () => {
    const m = await request(app).get("/metrics");
    expect(m.text).toMatch(/http_requests_total\{method="GET"/); expect(m.text).toMatch(/process_uptime_seconds/);
    const h = await request(app).get("/health");
    expect(h.headers["x-content-type-options"]).toBe("nosniff"); expect(h.headers["x-powered-by"]).toBeUndefined();
    const bad = await request(app).post("/api/v1/auth/login").set("content-type", "application/json").send("{not json");
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toMatch(/at \w+|node_modules|\.ts:/);
  });
});
