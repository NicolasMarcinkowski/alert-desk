-- AlterTable
ALTER TABLE "app"."broker_accounts" ADD COLUMN     "activity_coverage" JSONB;

-- AlterTable
ALTER TABLE "trading"."round_trips" ADD COLUMN     "opened_before_history" BOOLEAN NOT NULL DEFAULT false;
