-- Plans suivis rouverts quand leur trade se rouvre (ajout seul).
-- AlterTable
ALTER TABLE "app"."trade_plans" ADD COLUMN     "premium_target_pct" DECIMAL(12,6),
ADD COLUMN     "premium_stop_pct" DECIMAL(12,6),
ADD COLUMN     "closed_with_trip" BOOLEAN NOT NULL DEFAULT false;

-- Sorties sur prime des plans existants, relues sur leurs règles (seuil = prime payée × (1 ± % / 100)) ;
-- les règles d'un plan clos ont déjà été supprimées : ses pourcentages restent inconnus.
UPDATE "app"."trade_plans" p
SET "premium_target_pct" = ROUND((r."threshold" / p."entry_premium" - 1) * 100, 6)
FROM "app"."alert_rules" r
WHERE p."entry_premium" > 0
  AND r."indicator_params"->>'managedBy' = 'plans'
  AND r."indicator_params"->>'planId' = p."id"
  AND r."indicator_params"->>'role' = 'premiumTarget';

UPDATE "app"."trade_plans" p
SET "premium_stop_pct" = ROUND((1 - r."threshold" / p."entry_premium") * 100, 6)
FROM "app"."alert_rules" r
WHERE p."entry_premium" > 0
  AND r."indicator_params"->>'managedBy' = 'plans'
  AND r."indicator_params"->>'planId' = p."id"
  AND r."indicator_params"->>'role' = 'premiumStop';

-- Plans fermés par l'entretien : la fermeture reprend l'heure de clôture du trade rattaché,
-- une fermeture à la main (« J'ai vendu ») prend l'heure du clic.
UPDATE "app"."trade_plans" p
SET "closed_with_trip" = true
FROM "trading"."round_trips" t
WHERE p."round_trip_id" = t."id"
  AND p."state" = 'CLOSED'
  AND t."closed_at" = p."closed_at";
