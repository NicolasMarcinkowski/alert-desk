-- Suivi simulé du Radar : entrée à la première chaîne datée après la détection (ajout seul).
-- AlterTable
ALTER TABLE "app"."radar_watches" ADD COLUMN     "entry_ask" DECIMAL(18,6),
ADD COLUMN     "entry_at" TIMESTAMP(3);

