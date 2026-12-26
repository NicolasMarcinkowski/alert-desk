-- AlterTable : essais du jour par auteur, comptés en base (les passages existants en valent un)
ALTER TABLE "app"."idea_runs" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 1;
