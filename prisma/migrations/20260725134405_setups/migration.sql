-- CreateEnum
CREATE TYPE "app"."SetupDirection" AS ENUM ('CALL', 'PUT');

-- CreateEnum
CREATE TYPE "app"."SetupState" AS ENUM ('SIGNALED', 'ACTIVE', 'CANCELLED', 'STOPPED', 'TARGET', 'TIME_STOP');

-- CreateTable
CREATE TABLE "app"."setups" (
    "id" TEXT NOT NULL,
    "strategy" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "direction" "app"."SetupDirection" NOT NULL,
    "state" "app"."SetupState" NOT NULL DEFAULT 'SIGNALED',
    "entry" DECIMAL(18,6) NOT NULL,
    "stop" DECIMAL(18,6) NOT NULL,
    "target_1" DECIMAL(18,6) NOT NULL,
    "target_2" DECIMAL(18,6),
    "time_stop_days" INTEGER NOT NULL,
    "entry_window_days" INTEGER NOT NULL,
    "cancel_gap_atr" DECIMAL(10,4) NOT NULL,
    "exit_rule" TEXT NOT NULL,
    "risk_pct" DECIMAL(10,4) NOT NULL,
    "delta_assumed" DECIMAL(10,4) NOT NULL,
    "option_advice" TEXT NOT NULL,
    "atr_at_signal" DECIMAL(18,6) NOT NULL,
    "context" JSONB,
    "signal_day" TEXT NOT NULL,
    "signaled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activated_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "outcome_r" DECIMAL(10,4),
    "resolution" TEXT,

    CONSTRAINT "setups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "setups_state_idx" ON "app"."setups"("state");

-- CreateIndex
CREATE INDEX "setups_signaled_at_idx" ON "app"."setups"("signaled_at");

-- CreateIndex
CREATE UNIQUE INDEX "setups_strategy_symbol_signal_day_key" ON "app"."setups"("strategy", "symbol", "signal_day");
