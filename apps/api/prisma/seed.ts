import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
const db = new PrismaClient();
const pw = process.env.SEED_PASSWORD;
if (!pw) throw new Error("SEED_PASSWORD required");
const roles: [string, Role][] = [["rep","SALES_REP"],["manager","SALES_MANAGER"],["marketing","MARKETING"],["support","SUPPORT"],["admin","ADMIN"]];
async function main() {
  const hash = await bcrypt.hash(pw!, 10);
  for (const slug of ["acme", "globex"]) {
    const org = (await db.organization.findFirst({ where: { name: slug } })) ?? (await db.organization.create({ data: { name: slug } }));
    const team = await db.team.upsert({ where: { orgId_name: { orgId: org.id, name: "Core" } }, update: {}, create: { orgId: org.id, name: "Core" } });
    const other = await db.team.upsert({ where: { orgId_name: { orgId: org.id, name: "Other" } }, update: {}, create: { orgId: org.id, name: "Other" } });
    await db.user.upsert({ where: { orgId_email: { orgId: org.id, email: `rep2@${slug}.example` } }, update: {}, create: { orgId: org.id, teamId: other.id, email: `rep2@${slug}.example`, name: `rep2 ${slug}`, role: "SALES_REP", passwordHash: hash } });
    const pipe = await db.pipeline.upsert({ where: { orgId_name: { orgId: org.id, name: "Default" } }, update: {}, create: { orgId: org.id, name: "Default" } });
    const stages: [string, number, boolean, boolean][] = [["Prospecting", 10, false, false], ["Qualified", 25, false, false], ["Proposal", 50, false, false], ["Negotiation", 75, false, false], ["Won", 100, true, false], ["Lost", 0, false, true]];
    for (const [i, [name, probability, isWon, isLost]] of stages.entries())
      await db.stage.upsert({ where: { pipelineId_name: { pipelineId: pipe.id, name } }, update: {}, create: { orgId: org.id, pipelineId: pipe.id, name, position: i, probability, isWon, isLost } });
    for (const [r, role] of roles)
      await db.user.upsert({ where: { orgId_email: { orgId: org.id, email: `${r}@${slug}.example` } }, update: {}, create: { orgId: org.id, teamId: team.id, email: `${r}@${slug}.example`, name: `${r} ${slug}`, role, passwordHash: hash } });
    const rep = await db.user.findFirstOrThrow({ where: { orgId: org.id, email: `rep@${slug}.example` } });
    const co = await db.company.upsert({ where: { orgId_nameKey: { orgId: org.id, nameKey: "initech" } }, update: {}, create: { orgId: org.id, ownerId: rep.id, teamId: team.id, name: "Initech", nameKey: "initech", industry: "Software" } });
    if (!(await db.opportunity.findFirst({ where: { orgId: org.id, title: "Initech renewal" } })))
      await db.opportunity.create({ data: { orgId: org.id, ownerId: rep.id, teamId: team.id, pipelineId: pipe.id, stageId: (await db.stage.findFirstOrThrow({ where: { pipelineId: pipe.id, name: "Qualified" } })).id, companyId: co.id, title: "Initech renewal", amount: 12000 } });
    await db.lead.upsert({ where: { orgId_emailKey: { orgId: org.id, emailKey: "sam@example.test" } }, update: {}, create: { orgId: org.id, ownerId: rep.id, teamId: team.id, name: "Sam Synthetic", email: "sam@example.test", emailKey: "sam@example.test", source: "web" } });
  }
  console.log("seeded");
}
main().finally(() => db.$disconnect());
