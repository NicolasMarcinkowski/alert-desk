-- CreateEnum
CREATE TYPE "app"."IdeaRunStatus" AS ENUM ('PENDING', 'DONE', 'REFUSED', 'ERROR');

-- CreateEnum
CREATE TYPE "app"."IdeaEntry" AS ENUM ('ABOVE', 'BELOW');

-- AlterEnum
ALTER TYPE "app"."OutcomeSource" ADD VALUE 'IDEAS';

-- AlterTable
ALTER TABLE "app"."users" ADD COLUMN     "ai_ideas" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "app"."idea_runs" (
    "day" TEXT NOT NULL,
    "status" "app"."IdeaRunStatus" NOT NULL DEFAULT 'PENDING',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "model" TEXT NOT NULL,
    "prompt_version" INTEGER NOT NULL,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "summary" TEXT,
    "proposed" INTEGER NOT NULL DEFAULT 0,
    "rejected" JSONB,
    "error" TEXT,

    CONSTRAINT "idea_runs_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "app"."ideas" (
    "id" TEXT NOT NULL,
    "run_day" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "direction" "app"."SetupDirection" NOT NULL,
    "entry" "app"."IdeaEntry" NOT NULL,
    "entry_level" DECIMAL(18,6) NOT NULL,
    "target_spot" DECIMAL(18,6) NOT NULL,
    "stop_spot" DECIMAL(18,6) NOT NULL,
    "valid_until" DATE NOT NULL,
    "thesis" TEXT NOT NULL,
    "spot_at_creation" DECIMAL(18,6) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ideas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ideas_symbol_valid_until_idx" ON "app"."ideas"("symbol", "valid_until");

-- AddForeignKey
ALTER TABLE "app"."ideas" ADD CONSTRAINT "ideas_run_day_fkey" FOREIGN KEY ("run_day") REFERENCES "app"."idea_runs"("day") ON DELETE CASCADE ON UPDATE CASCADE;
