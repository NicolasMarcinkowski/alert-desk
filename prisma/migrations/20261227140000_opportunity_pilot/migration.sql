ALTER TABLE "app"."users" ADD COLUMN "opportunity_personal_ai" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "app"."opportunity_daily_budget" (
    "day" TEXT NOT NULL,
    "calls" INTEGER NOT NULL,
    CONSTRAINT "opportunity_daily_budget_pkey" PRIMARY KEY ("day")
);
