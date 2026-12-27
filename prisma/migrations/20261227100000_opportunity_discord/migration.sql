-- AlterTable : préférence Discord des cassures publiques, désactivée par défaut (les abonnements existants ne changent pas)
ALTER TABLE "app"."users" ADD COLUMN     "opportunity_discord" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "app"."opportunity_deliveries" (
    "opportunity_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "http_status" INTEGER,
    "confirmed_at" TIMESTAMP(3) NOT NULL,
    "attempted_at" TIMESTAMP(3),
    "accepted_at" TIMESTAMP(3),

    CONSTRAINT "opportunity_deliveries_pkey" PRIMARY KEY ("opportunity_id","user_id","channel")
);

-- CreateIndex
CREATE INDEX "opportunity_deliveries_user_id_confirmed_at_idx" ON "app"."opportunity_deliveries"("user_id", "confirmed_at");

-- AddForeignKey
ALTER TABLE "app"."opportunity_deliveries" ADD CONSTRAINT "opportunity_deliveries_opportunity_id_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "app"."opportunities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."opportunity_deliveries" ADD CONSTRAINT "opportunity_deliveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
