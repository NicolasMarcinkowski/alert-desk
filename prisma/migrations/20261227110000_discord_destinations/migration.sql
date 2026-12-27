-- Plusieurs salons Discord. Évolution additive : notification_channels garde sa
-- contrainte (un canal par type = destination par défaut) et ses lignes chiffrées.

-- AlterTable
ALTER TABLE "app"."notification_channels" ADD COLUMN     "last_test_at" TIMESTAMP(3),
ADD COLUMN     "last_test_ok" BOOLEAN;

-- CreateTable
CREATE TABLE "app"."notification_destinations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "config_encrypted" TEXT NOT NULL,
    "last_test_at" TIMESTAMP(3),
    "last_test_ok" BOOLEAN,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."notification_routes" (
    "user_id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "destination_id" TEXT,
    "acknowledged_at" TIMESTAMP(3),

    CONSTRAINT "notification_routes_pkey" PRIMARY KEY ("user_id","category")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_destinations_user_id_label_key" ON "app"."notification_destinations"("user_id", "label");

-- AddForeignKey
ALTER TABLE "app"."notification_destinations" ADD CONSTRAINT "notification_destinations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."notification_routes" ADD CONSTRAINT "notification_routes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."notification_routes" ADD CONSTRAINT "notification_routes_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "app"."notification_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
