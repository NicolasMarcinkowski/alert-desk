-- CreateEnum
CREATE TYPE "app"."TradePlanOrigin" AS ENUM ('SETUP', 'ALERT', 'MANUAL');

-- CreateEnum
CREATE TYPE "app"."TradePlanState" AS ENUM ('OPEN', 'CLOSED', 'EXPIRED');

-- AlterTable
ALTER TABLE "app"."alert_rules" ADD COLUMN     "expires_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "app"."trade_plans" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "origin" "app"."TradePlanOrigin" NOT NULL,
    "origin_id" TEXT,
    "symbol" TEXT NOT NULL,
    "strike" DECIMAL(18,6) NOT NULL,
    "expiry" DATE NOT NULL,
    "put_call" "trading"."PutCall" NOT NULL,
    "occ_symbol" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "entry_premium" DECIMAL(18,6) NOT NULL,
    "entry_spot" DECIMAL(18,6),
    "declared_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "target_spot" DECIMAL(18,6),
    "stop_spot" DECIMAL(18,6),
    "exit_by" DATE,
    "exit_by_notified_at" TIMESTAMP(3),
    "note" TEXT,
    "state" "app"."TradePlanState" NOT NULL DEFAULT 'OPEN',
    "closed_at" TIMESTAMP(3),
    "exit_premium" DECIMAL(18,6),
    "round_trip_id" TEXT,

    CONSTRAINT "trade_plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "trade_plans_round_trip_id_key" ON "app"."trade_plans"("round_trip_id");

-- CreateIndex
CREATE INDEX "trade_plans_user_id_state_idx" ON "app"."trade_plans"("user_id", "state");

-- AddForeignKey
ALTER TABLE "app"."trade_plans" ADD CONSTRAINT "trade_plans_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."trade_plans" ADD CONSTRAINT "trade_plans_round_trip_id_fkey" FOREIGN KEY ("round_trip_id") REFERENCES "trading"."round_trips"("id") ON DELETE SET NULL ON UPDATE CASCADE;
