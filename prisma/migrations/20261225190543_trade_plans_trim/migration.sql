/*
  Warnings:

  - You are about to drop the column `exit_premium` on the `trade_plans` table. All the data in the column will be lost.
  - You are about to drop the column `note` on the `trade_plans` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "app"."trade_plans" DROP COLUMN "exit_premium",
DROP COLUMN "note";
