-- AlterTable : second message Discord (avis IA), préférence distincte et désactivée par défaut
ALTER TABLE "app"."users" ADD COLUMN     "opportunity_advice_discord" BOOLEAN NOT NULL DEFAULT false;
