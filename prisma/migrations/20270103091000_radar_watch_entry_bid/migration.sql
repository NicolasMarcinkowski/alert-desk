-- Paliers négatifs du suivi radar mesurés depuis le prix acheteur de l'entrée.
-- Colonne facultative : les suivis déjà commencés n'annoncent plus de palier
-- négatif tant qu'une cotation avec acheteur ne l'a pas renseignée.
ALTER TABLE "app"."radar_watches" ADD COLUMN "entry_bid" DECIMAL(18,6);
