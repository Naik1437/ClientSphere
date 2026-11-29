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
    for (const [r, role] of roles)
      await db.user.upsert({ where: { orgId_email: { orgId: org.id, email: `${r}@${slug}.example` } }, update: {}, create: { orgId: org.id, teamId: team.id, email: `${r}@${slug}.example`, name: `${r} ${slug}`, role, passwordHash: hash } });
  }
  console.log("seeded");
}
main().finally(() => db.$disconnect());
