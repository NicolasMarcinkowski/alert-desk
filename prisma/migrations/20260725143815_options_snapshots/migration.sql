-- CreateTable
CREATE TABLE "app"."options_snapshots" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "data_date" TEXT NOT NULL,
    "spot" DECIMAL(18,6) NOT NULL,
    "expiry" TEXT NOT NULL,
    "atm_iv" DECIMAL(10,6),
    "total_gex" DECIMAL(24,4) NOT NULL,
    "gamma_flip" DECIMAL(18,6),
    "put_call_oi" DECIMAL(10,4),
    "put_call_vol" DECIMAL(10,4),
    "call_wall" DECIMAL(18,6),
    "put_wall" DECIMAL(18,6),
    "max_pain" DECIMAL(18,6),
    "captured_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "options_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "options_snapshots_symbol_data_date_key" ON "app"."options_snapshots"("symbol", "data_date");
