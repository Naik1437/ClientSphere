-- DropForeignKey
ALTER TABLE "ContactCompany" DROP CONSTRAINT "ContactCompany_contactId_fkey";

-- DropForeignKey
ALTER TABLE "ContactCompany" DROP CONSTRAINT "ContactCompany_companyId_fkey";

-- DropForeignKey
ALTER TABLE "Stage" DROP CONSTRAINT "Stage_pipelineId_fkey";

-- DropForeignKey
ALTER TABLE "OpportunityMember" DROP CONSTRAINT "OpportunityMember_opportunityId_fkey";

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "consentEmail" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "consent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "consentAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Integration" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SANDBOX',
    "lastEventAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "Integration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEvent_orgId_source_eventId_key" ON "WebhookEvent"("orgId", "source", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "Integration_orgId_kind_key" ON "Integration"("orgId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "Company_id_orgId_key" ON "Company"("id", "orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_id_orgId_key" ON "Contact"("id", "orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Pipeline_id_orgId_key" ON "Pipeline"("id", "orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Opportunity_id_orgId_key" ON "Opportunity"("id", "orgId");

-- AddForeignKey
ALTER TABLE "ContactCompany" ADD CONSTRAINT "ContactCompany_contactId_orgId_fkey" FOREIGN KEY ("contactId", "orgId") REFERENCES "Contact"("id", "orgId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactCompany" ADD CONSTRAINT "ContactCompany_companyId_orgId_fkey" FOREIGN KEY ("companyId", "orgId") REFERENCES "Company"("id", "orgId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stage" ADD CONSTRAINT "Stage_pipelineId_orgId_fkey" FOREIGN KEY ("pipelineId", "orgId") REFERENCES "Pipeline"("id", "orgId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpportunityMember" ADD CONSTRAINT "OpportunityMember_opportunityId_orgId_fkey" FOREIGN KEY ("opportunityId", "orgId") REFERENCES "Opportunity"("id", "orgId") ON DELETE CASCADE ON UPDATE CASCADE;

