ALTER TABLE "app"."users"
  ADD COLUMN "idea_digest" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "idea_digest_day" TEXT;
ALTER TABLE "app"."idea_tracking" ADD COLUMN "target_progress" DECIMAL(12,6);
