-- CreateEnum
CREATE TYPE "app"."OutcomeOrigin" AS ENUM ('LIVE', 'BACKFILL');

-- DropIndex
DROP INDEX "app"."signal_outcomes_source_signal_id_horizon_execution_version_key";

-- DropIndex
DROP INDEX "app"."signal_outcomes_status_idx";

-- AlterTable
ALTER TABLE "app"."signal_outcomes" ADD COLUMN     "benchmark_return_pct" DECIMAL(12,6),
ADD COLUMN     "origin" "app"."OutcomeOrigin" NOT NULL DEFAULT 'LIVE';

-- CreateTable
CREATE TABLE "app"."job_heartbeats" (
    "job" TEXT NOT NULL,
    "last_call_at" TIMESTAMP(3),
    "last_ok_at" TIMESTAMP(3),
    "last_error_at" TIMESTAMP(3),
    "last_error" TEXT,
    "last_duration_ms" INTEGER,
    "details" JSONB,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_heartbeats_pkey" PRIMARY KEY ("job")
);

-- CreateIndex
CREATE INDEX "signal_outcomes_origin_status_idx" ON "app"."signal_outcomes"("origin", "status");

-- CreateIndex
CREATE UNIQUE INDEX "signal_outcomes_identity_key" ON "app"."signal_outcomes"("source", "origin", "signal_id", "strategy_version", "execution_version", "horizon");

