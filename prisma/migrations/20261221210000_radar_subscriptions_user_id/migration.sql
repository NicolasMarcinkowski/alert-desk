-- Convention snake_case (invariant 6) : radar_subscriptions.userId → user_id.
-- Renommages purs, aucune perte de données. La pkey ne porte pas le nom de la colonne.
ALTER TABLE "app"."radar_subscriptions" RENAME COLUMN "userId" TO "user_id";
ALTER TABLE "app"."radar_subscriptions" RENAME CONSTRAINT "radar_subscriptions_userId_fkey" TO "radar_subscriptions_user_id_fkey";
