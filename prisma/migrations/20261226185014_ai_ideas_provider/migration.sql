/*
  Warnings:

  - The primary key for the `idea_runs` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - Added the required column `provider` to the `idea_runs` table without a default value. This is not possible if the table is not empty.
  - Added the required column `provider` to the `ideas` table without a default value. This is not possible if the table is not empty.

*/
-- DropForeignKey
ALTER TABLE "app"."ideas" DROP CONSTRAINT "ideas_run_day_fkey";

-- AlterTable
ALTER TABLE "app"."idea_runs" DROP CONSTRAINT "idea_runs_pkey",
ADD COLUMN     "provider" TEXT NOT NULL,
ADD CONSTRAINT "idea_runs_pkey" PRIMARY KEY ("day", "provider");

-- AlterTable
ALTER TABLE "app"."ideas" ADD COLUMN     "provider" TEXT NOT NULL;

-- AddForeignKey
ALTER TABLE "app"."ideas" ADD CONSTRAINT "ideas_run_day_provider_fkey" FOREIGN KEY ("run_day", "provider") REFERENCES "app"."idea_runs"("day", "provider") ON DELETE CASCADE ON UPDATE CASCADE;
