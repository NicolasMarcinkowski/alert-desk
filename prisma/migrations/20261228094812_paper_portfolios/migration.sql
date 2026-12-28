-- CreateTable
CREATE TABLE "app"."paper_portfolios" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "life" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "start_cash" DECIMAL(18,4) NOT NULL,
    "start_fx" DECIMAL(18,8) NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "spy_shares" DECIMAL(18,6),
    "ended_at" TIMESTAMP(3),
    "end_reason" TEXT,

    CONSTRAINT "paper_portfolios_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."paper_orders" (
    "id" TEXT NOT NULL,
    "portfolio_id" TEXT NOT NULL,
    "decided_at" TIMESTAMP(3) NOT NULL,
    "run_day" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "right" TEXT,
    "expiry_days" INTEGER,
    "moneyness" TEXT,
    "contracts" INTEGER,
    "stop_spot" DECIMAL(18,6),
    "target_spot" DECIMAL(18,6),
    "exit_by" TEXT,
    "closes_fill_id" TEXT,
    "reason" TEXT,
    "rejected" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "paper_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."paper_fills" (
    "id" TEXT NOT NULL,
    "portfolio_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "filled_at" TIMESTAMP(3) NOT NULL,
    "quote_at" TIMESTAMP(3),
    "contract" TEXT,
    "expiry" TEXT,
    "strike" DECIMAL(18,4),
    "right" TEXT,
    "contracts" INTEGER,
    "price" DECIMAL(18,4),
    "bid" DECIMAL(18,4),
    "ask" DECIMAL(18,4),
    "spot" DECIMAL(18,6),
    "fees" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "cash_delta" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "closes_fill_id" TEXT,
    "note" TEXT,

    CONSTRAINT "paper_fills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."paper_marks" (
    "id" TEXT NOT NULL,
    "portfolio_id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "cash" DECIMAL(18,4) NOT NULL,
    "positions_value" DECIMAL(18,4) NOT NULL,
    "equity" DECIMAL(18,4) NOT NULL,
    "spy_equity" DECIMAL(18,4),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "paper_marks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "paper_portfolios_provider_life_key" ON "app"."paper_portfolios"("provider", "life");

-- CreateIndex
CREATE INDEX "paper_orders_portfolio_id_decided_at_idx" ON "app"."paper_orders"("portfolio_id", "decided_at");

-- CreateIndex
CREATE UNIQUE INDEX "paper_fills_order_id_key" ON "app"."paper_fills"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "paper_fills_closes_fill_id_key" ON "app"."paper_fills"("closes_fill_id");

-- CreateIndex
CREATE INDEX "paper_fills_portfolio_id_filled_at_idx" ON "app"."paper_fills"("portfolio_id", "filled_at");

-- CreateIndex
CREATE UNIQUE INDEX "paper_marks_portfolio_id_day_key" ON "app"."paper_marks"("portfolio_id", "day");

-- AddForeignKey
ALTER TABLE "app"."paper_orders" ADD CONSTRAINT "paper_orders_portfolio_id_fkey" FOREIGN KEY ("portfolio_id") REFERENCES "app"."paper_portfolios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."paper_fills" ADD CONSTRAINT "paper_fills_portfolio_id_fkey" FOREIGN KEY ("portfolio_id") REFERENCES "app"."paper_portfolios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."paper_fills" ADD CONSTRAINT "paper_fills_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "app"."paper_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."paper_marks" ADD CONSTRAINT "paper_marks_portfolio_id_fkey" FOREIGN KEY ("portfolio_id") REFERENCES "app"."paper_portfolios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Journal en ajout seul : un ordre, une exécution ou une valorisation ne se
-- modifie ni ne se supprime, d'où que vienne la tentative. C'est la garantie
-- de l'essai : le résultat affiché est celui qui a été écrit le jour même.
CREATE FUNCTION "app"."paper_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Portefeuille simulé : % interdit sur % (journal en ajout seul)', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "paper_orders_append_only" BEFORE UPDATE OR DELETE ON "app"."paper_orders"
  FOR EACH ROW EXECUTE FUNCTION "app"."paper_append_only"();
CREATE TRIGGER "paper_orders_no_truncate" BEFORE TRUNCATE ON "app"."paper_orders"
  FOR EACH STATEMENT EXECUTE FUNCTION "app"."paper_append_only"();
CREATE TRIGGER "paper_fills_append_only" BEFORE UPDATE OR DELETE ON "app"."paper_fills"
  FOR EACH ROW EXECUTE FUNCTION "app"."paper_append_only"();
CREATE TRIGGER "paper_fills_no_truncate" BEFORE TRUNCATE ON "app"."paper_fills"
  FOR EACH STATEMENT EXECUTE FUNCTION "app"."paper_append_only"();
CREATE TRIGGER "paper_marks_append_only" BEFORE UPDATE OR DELETE ON "app"."paper_marks"
  FOR EACH ROW EXECUTE FUNCTION "app"."paper_append_only"();
CREATE TRIGGER "paper_marks_no_truncate" BEFORE TRUNCATE ON "app"."paper_marks"
  FOR EACH STATEMENT EXECUTE FUNCTION "app"."paper_append_only"();

-- Une vie du portefeuille : seules la fin de vie et la référence SPY s'écrivent
-- après coup, une seule fois. Le capital et la date de départ ne bougent pas.
CREATE FUNCTION "app"."paper_portfolio_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Portefeuille simulé : % interdit sur paper_portfolios', TG_OP;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."provider" IS DISTINCT FROM OLD."provider"
     OR NEW."life" IS DISTINCT FROM OLD."life"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."start_cash" IS DISTINCT FROM OLD."start_cash"
     OR NEW."start_fx" IS DISTINCT FROM OLD."start_fx"
     OR NEW."started_at" IS DISTINCT FROM OLD."started_at"
     OR (OLD."spy_shares" IS NOT NULL AND NEW."spy_shares" IS DISTINCT FROM OLD."spy_shares")
     OR (OLD."ended_at" IS NOT NULL AND (NEW."ended_at" IS DISTINCT FROM OLD."ended_at"
                                         OR NEW."end_reason" IS DISTINCT FROM OLD."end_reason")) THEN
    RAISE EXCEPTION 'Portefeuille simulé : une vie ne se réécrit pas';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "paper_portfolios_guard" BEFORE UPDATE OR DELETE ON "app"."paper_portfolios"
  FOR EACH ROW EXECUTE FUNCTION "app"."paper_portfolio_guard"();
CREATE TRIGGER "paper_portfolios_no_truncate" BEFORE TRUNCATE ON "app"."paper_portfolios"
  FOR EACH STATEMENT EXECUTE FUNCTION "app"."paper_portfolio_guard"();
