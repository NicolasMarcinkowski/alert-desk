/*
  Warnings:

  - You are about to drop the column `entry` on the `ideas` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "app"."ideas" DROP COLUMN "entry";

-- DropEnum
DROP TYPE "app"."IdeaEntry";
