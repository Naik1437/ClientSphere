CREATE UNIQUE INDEX "User_id_orgId_key" ON "User"("id", "orgId");
ALTER TABLE "RefreshToken" ADD COLUMN "familyId" TEXT;
UPDATE "RefreshToken" SET "familyId" = "id" WHERE "familyId" IS NULL;
ALTER TABLE "RefreshToken" ALTER COLUMN "familyId" SET NOT NULL;
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");
ALTER TABLE "OpportunityMember" ADD CONSTRAINT "OpportunityMember_userId_orgId_fkey" FOREIGN KEY ("userId", "orgId") REFERENCES "User"("id", "orgId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_companyId_orgId_fkey" FOREIGN KEY ("companyId", "orgId") REFERENCES "Company"("id", "orgId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_contactId_orgId_fkey" FOREIGN KEY ("contactId", "orgId") REFERENCES "Contact"("id", "orgId") ON DELETE RESTRICT ON UPDATE CASCADE;

