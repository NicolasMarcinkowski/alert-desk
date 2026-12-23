-- AlterTable
ALTER TABLE "app"."setups" ADD COLUMN     "evidence" JSONB,
ADD COLUMN     "recommended" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "app"."rule_studies" (
    "key" TEXT NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "rule_studies_pkey" PRIMARY KEY ("key")
);

