-- AlterTable
ALTER TABLE "app"."setups" ADD COLUMN     "entry_mode" TEXT NOT NULL DEFAULT 'signal_close',
ADD COLUMN     "notified_at" TIMESTAMP(3);
