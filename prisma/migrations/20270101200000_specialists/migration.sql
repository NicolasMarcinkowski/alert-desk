-- Spécialistes par titre (pilote, lib/specialists) : mémoire par action, dossiers figés,
-- tâches et avis par auteur, budget d'appels. Ajout seul : aucune table existante n'est touchée,
-- l'application d'avant continue de tourner sur cette base.

-- CreateTable
CREATE TABLE "app"."specialist_facts" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "ref_key" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "published_at" TIMESTAMP(3),
    "first_seen_at" TIMESTAMP(3) NOT NULL,
    "ingested_at" TIMESTAMP(3) NOT NULL,
    "content_hash" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "url" TEXT,

    CONSTRAINT "specialist_facts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."specialist_reads" (
    "symbol" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "observed_at" TIMESTAMP(3) NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "items" INTEGER NOT NULL,
    "ingested_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "specialist_reads_pkey" PRIMARY KEY ("symbol","kind","observed_at")
);

-- CreateTable
CREATE TABLE "app"."specialist_events" (
    "id" TEXT NOT NULL,
    "signal_id" TEXT NOT NULL,
    "protocol_version" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "direction" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "tier" INTEGER,
    "slot_key" TEXT,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "entry_at" TIMESTAMP(3) NOT NULL,
    "deadline_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "exclusion" TEXT,
    "detail" TEXT,
    "strategy_version" INTEGER NOT NULL,
    "execution_version" INTEGER NOT NULL,
    "prompt_version" INTEGER NOT NULL,
    "dossier" JSONB,
    "dossier_hash" TEXT,
    "brief" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "specialist_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."specialist_tasks" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "state" TEXT NOT NULL,
    "detail" TEXT,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "deadline_at" TIMESTAMP(3) NOT NULL,
    "queued_at" TIMESTAMP(3) NOT NULL,
    "attempt" TEXT,
    "leased_at" TIMESTAMP(3),
    "lease_until" TIMESTAMP(3),
    "received_at" TIMESTAMP(3),
    "model" TEXT,
    "prompt_version" INTEGER NOT NULL,
    "decision" TEXT,
    "reason" TEXT,
    "risk" TEXT,
    "fact_refs" JSONB,
    "failure" TEXT,
    "error" TEXT,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,

    CONSTRAINT "specialist_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."specialist_budget" (
    "provider" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "calls" INTEGER NOT NULL,

    CONSTRAINT "specialist_budget_pkey" PRIMARY KEY ("provider","period","simulated")
);

-- CreateIndex
CREATE INDEX "specialist_facts_symbol_kind_first_seen_at_idx" ON "app"."specialist_facts"("symbol", "kind", "first_seen_at");

-- CreateIndex
CREATE UNIQUE INDEX "specialist_facts_symbol_kind_ref_key_revision_key" ON "app"."specialist_facts"("symbol", "kind", "ref_key", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "specialist_events_slot_key_key" ON "app"."specialist_events"("slot_key");

-- CreateIndex
CREATE INDEX "specialist_events_day_mode_idx" ON "app"."specialist_events"("day", "mode");

-- CreateIndex
CREATE INDEX "specialist_events_symbol_detected_at_idx" ON "app"."specialist_events"("symbol", "detected_at");

-- CreateIndex
CREATE UNIQUE INDEX "specialist_events_signal_id_protocol_version_key" ON "app"."specialist_events"("signal_id", "protocol_version");

-- CreateIndex
CREATE INDEX "specialist_tasks_provider_simulated_state_deadline_at_idx" ON "app"."specialist_tasks"("provider", "simulated", "state", "deadline_at");

-- CreateIndex
CREATE UNIQUE INDEX "specialist_tasks_event_id_provider_key" ON "app"."specialist_tasks"("event_id", "provider");

-- AddForeignKey
ALTER TABLE "app"."specialist_tasks" ADD CONSTRAINT "specialist_tasks_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "app"."specialist_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

