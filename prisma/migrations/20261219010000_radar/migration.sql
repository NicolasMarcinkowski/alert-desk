-- CreateTable
CREATE TABLE "app"."radar_scans" (
    "symbol" TEXT NOT NULL,
    "updated" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "radar_scans_pkey" PRIMARY KEY ("symbol")
);

-- CreateTable
CREATE TABLE "app"."radar_signals" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "detected" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" JSONB NOT NULL,
    "analysis" TEXT,
    "result" DECIMAL(14,6),

    CONSTRAINT "radar_signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."radar_budget" (
    "month" TEXT NOT NULL,
    "calls" INTEGER NOT NULL,

    CONSTRAINT "radar_budget_pkey" PRIMARY KEY ("month")
);

-- CreateTable
CREATE TABLE "app"."radar_subscriptions" (
    "userId" TEXT NOT NULL,
    "telegram" BOOLEAN NOT NULL,
    "discord" BOOLEAN NOT NULL,

    CONSTRAINT "radar_subscriptions_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "radar_signals_detected_idx" ON "app"."radar_signals"("detected");

-- AddForeignKey
ALTER TABLE "app"."radar_subscriptions" ADD CONSTRAINT "radar_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
