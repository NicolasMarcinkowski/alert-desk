-- CreateEnum
CREATE TYPE "app"."OutcomeSource" AS ENUM ('RADAR', 'SETUPS');

-- CreateEnum
CREATE TYPE "app"."OutcomeStatus" AS ENUM ('PENDING', 'RESOLVED', 'INSUFFICIENT_DATA', 'NOT_TRIGGERED');

-- CreateEnum
CREATE TYPE "app"."MarketRegime" AS ENUM ('BULL_LOW_VOL', 'BULL_HIGH_VOL', 'BEAR_LOW_VOL', 'BEAR_HIGH_VOL', 'UNKNOWN');

-- CreateTable
CREATE TABLE "app"."intraday_bars" (
    "symbol" TEXT NOT NULL,
    "interval" TEXT NOT NULL,
    "t" TIMESTAMP(3) NOT NULL,
    "open" DECIMAL(18,6) NOT NULL,
    "high" DECIMAL(18,6) NOT NULL,
    "low" DECIMAL(18,6) NOT NULL,
    "close" DECIMAL(18,6) NOT NULL,
    "volume" BIGINT NOT NULL,
    "provider" TEXT NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "intraday_bars_pkey" PRIMARY KEY ("symbol","interval","t")
);

-- CreateTable
CREATE TABLE "app"."signal_outcomes" (
    "id" TEXT NOT NULL,
    "source" "app"."OutcomeSource" NOT NULL,
    "signal_id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "strategy_key" TEXT NOT NULL,
    "strategy_version" INTEGER NOT NULL,
    "execution_version" INTEGER NOT NULL,
    "horizon" TEXT NOT NULL,
    "direction" INTEGER NOT NULL,
    "regime" "app"."MarketRegime" NOT NULL,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "entry_rule" TEXT NOT NULL,
    "entry_level" DECIMAL(18,6),
    "entry_window_days" INTEGER NOT NULL DEFAULT 0,
    "cost_bps" DECIMAL(10,4) NOT NULL,
    "status" "app"."OutcomeStatus" NOT NULL DEFAULT 'PENDING',
    "entry_at" TIMESTAMP(3),
    "entry_price" DECIMAL(18,6),
    "exit_at" TIMESTAMP(3),
    "exit_price" DECIMAL(18,6),
    "gross_return_pct" DECIMAL(12,6),
    "net_return_pct" DECIMAL(12,6),
    "mfe_pct" DECIMAL(12,6),
    "mae_pct" DECIMAL(12,6),
    "detail" TEXT,
    "context" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signal_outcomes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "intraday_bars_symbol_t_idx" ON "app"."intraday_bars"("symbol", "t");

-- CreateIndex
CREATE INDEX "signal_outcomes_strategy_key_strategy_version_status_idx" ON "app"."signal_outcomes"("strategy_key", "strategy_version", "status");

-- CreateIndex
CREATE INDEX "signal_outcomes_symbol_detected_at_idx" ON "app"."signal_outcomes"("symbol", "detected_at");

-- CreateIndex
CREATE INDEX "signal_outcomes_status_idx" ON "app"."signal_outcomes"("status");

-- CreateIndex
CREATE UNIQUE INDEX "signal_outcomes_source_signal_id_horizon_execution_version_key" ON "app"."signal_outcomes"("source", "signal_id", "horizon", "execution_version");
