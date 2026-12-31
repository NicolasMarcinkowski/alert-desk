CREATE TABLE "app"."idea_tracking" (
    "idea_id" TEXT NOT NULL PRIMARY KEY REFERENCES "app"."ideas"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "origin" "app"."OutcomeOrigin" NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'WAITING',
    "entry_at" TIMESTAMP(3),
    "entry_price" DECIMAL(18,6),
    "exit_at" TIMESTAMP(3),
    "exit_price" DECIMAL(18,6),
    "net_pct" DECIMAL(18,6),
    "option_state" TEXT NOT NULL DEFAULT 'WAITING',
    "contract" TEXT,
    "expiry" TEXT,
    "buy_at" TIMESTAMP(3),
    "buy_ask" DECIMAL(18,6),
    "buy_bid" DECIMAL(18,6),
    "sell_at" TIMESTAMP(3),
    "sell_bid" DECIMAL(18,6),
    "sell_ask" DECIMAL(18,6),
    "option_net" DECIMAL(18,4)
);

-- Aucun prix d'option n'est reconstruit pour les idées antérieures.
INSERT INTO "app"."idea_tracking" ("idea_id", "origin", "option_state")
SELECT id, 'BACKFILL', 'HISTORICAL' FROM "app"."ideas";
