-- AlterTable
ALTER TABLE "app"."users" ADD COLUMN     "brief_sent_day" TEXT,
ADD COLUMN     "max_open_plans" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "morning_brief" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "risk_per_trade_pct" DECIMAL(6,3) NOT NULL DEFAULT 2;
