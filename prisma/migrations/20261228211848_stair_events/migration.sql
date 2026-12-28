-- CreateTable
CREATE TABLE "app"."stair_events" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "direction" INTEGER NOT NULL,
    "level" DECIMAL(18,6) NOT NULL,
    "stage" TEXT NOT NULL,
    "closed_reason" TEXT,
    "forming_at" TIMESTAMP(3),
    "forming_price" DECIMAL(18,6),
    "triggered_at" TIMESTAMP(3),
    "trigger_price" DECIMAL(18,6),
    "checks" JSONB NOT NULL DEFAULT '[]',
    "held" BOOLEAN,
    "contract" JSONB,
    "messages" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stair_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stair_events_day_idx" ON "app"."stair_events"("day");
