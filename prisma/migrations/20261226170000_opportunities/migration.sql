-- AlterEnum
ALTER TYPE "app"."OutcomeSource" ADD VALUE 'OPPORTUNITY';

-- AlterTable
ALTER TABLE "app"."users" ADD COLUMN     "opportunity_alerts" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "opportunity_telegram" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "app"."opportunities" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "symbol" TEXT NOT NULL,
    "direction" INTEGER NOT NULL,
    "strategy_version" INTEGER NOT NULL,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "tick_at" TIMESTAMP(3) NOT NULL,
    "price" DECIMAL(18,6) NOT NULL,
    "level" DECIMAL(18,6) NOT NULL,
    "context" JSONB NOT NULL,
    "filter_passed" BOOLEAN,
    "analysis_state" TEXT NOT NULL,
    "analysis" JSONB,
    "analyzed_at" TIMESTAMP(3),
    "checked_at" TIMESTAMP(3),
    "checked_price" DECIMAL(18,6),
    "held" BOOLEAN,

    CONSTRAINT "opportunities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."opportunity_budget" (
    "month" TEXT NOT NULL,
    "calls" INTEGER NOT NULL,

    CONSTRAINT "opportunity_budget_pkey" PRIMARY KEY ("month")
);

-- CreateIndex
CREATE INDEX "opportunities_user_id_detected_at_idx" ON "app"."opportunities"("user_id", "detected_at");

-- AddForeignKey
ALTER TABLE "app"."opportunities" ADD CONSTRAINT "opportunities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

