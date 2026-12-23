---
name: verify-app
description: Lance Alert Desk en local et déroule le smoke test complet (import fixture, idempotence, positions, alertes via inject-quote, SSE, auth fail-closed). À utiliser après toute évolution non triviale, avant commit.
---

# Vérification end-to-end d'Alert Desk

Délègue de préférence à l'agent `e2e-verifier` (il connaît la méthode). Sinon, déroule toi-même :

## Préparation

1. `docker compose up -d` — Postgres dev sur **5433**.
2. Serveur : réutilise le `yarn dev` existant sur 3000 s'il est frais (redémarré depuis le dernier `prisma generate`), sinon `npx next dev -p 3002` en arrière-plan.
3. `ADMIN_TOKEN=$(grep '^ADMIN_TOKEN=' .env | cut -d= -f2)`.

## Smoke test (dans l'ordre)

| # | Action | Attendu |
|---|--------|---------|
| 1 | `GET /login` sans session | 200, contient « Se connecter avec Google » |
| 2 | `GET /` et `GET /positions` sans session | 307 → /login |
| 3 | `GET /api/stream`, `/api/quotes`, `/api/admin/health` sans token | 401 |
| 4 | Seed test-user-1 + test-account-1 (voir agent e2e-verifier) puis `POST /api/admin/import-xml` avec `test/fixtures/activity-flex-sample.xml` | inserted=4 au 1er passage |
| 5 | Re-POST du même XML | inserted=0, updated=4 (idempotence) |
| 6 | psql : positions = exactement les 2 lignes du snapshot ; round-trip AAPL CLOSED avec realized_pnl=47.00, base 43.71 | ✓ |
| 7 | `GET /api/admin/health` avec token | engine.started=true, subscriptionCount ≥ 2 |
| 8 | Seed règle d'alerte (MSFT ≥ 450, cooldown 2 s) puis `inject-quote` 449 → 451 → 451 → 448 → 455 | 0 event → 1 event/COOLDOWN → pas de double fire → ARMED → 2 events |
| 9 | `yarn build` puis `yarn lint` | verts — ⚠️ vérifier le **code de sortie** sans pipe (`yarn lint > log 2>&1; echo $?`) : `\| tail` masque un échec |

## Setups (après toute évolution de lib/setups, lib/indicators, bars ou options)

1. Contrôles numériques des fonctions pures (~80 assertions, valeurs calculées à la main) :
   `for f in test/checks/check-*.ts; do node --experimental-transform-types --loader ./test/checks/alias-loader.mjs "$f"; done` — tout doit finir par « passent ».
2. ⚠️ Les routes `/api/cron/*` renvoient **404 sous `yarn dev`** (bug Turbopack) — les tester sur build prod : `yarn build && npx next start -p 3004`.

| # | Action | Attendu |
|---|--------|---------|
| S1 | `GET /api/cron/setups` sans token | 401 |
| S2 | Avec `Bearer CRON_SECRET` hors fenêtre de clôture US | `{skipped, reason}` |
| S3 | Avec token + `?force=true` | JSON `{created, resolved, skips, errors}` — toute donnée manquante (Yahoo 429, bougie du jour absente) DOIT apparaître dans skips/errors, jamais de crash ni de faux signal |
| S4 | `GET /setups` sans session | 307 → /login |
| S5 | `GET /api/cron/nightly` avec token | la réponse contient `optionsSnapshots` {captured, failed} |

## Labo, rejeu et santé (après toute évolution de lib/outcomes, lib/radar, lib/marketdata ou lib/ops)

Sur build prod avec le radar coupé : `yarn build && RADAR_DISABLED=1 npx next start -p 3004`.

| # | Action | Attendu |
|---|--------|---------|
| L1 | `POST /api/admin/backfill-intraday` sans token, puis avec `{"range":"10y"}` | 401, puis 400 |
| L2 | Avec token, corps `{}` | `failed: 0`, ~4 600 bougies par titre ; un 2ᵉ appel renvoie `stored: 0` (idempotence) |
| L3 | `POST /api/admin/radar-backfill` avec `{"symbols":["ZZZZ"]}`, puis `{}` | 400, puis `{signals, created = 6 × signals, resolution.errors = []}` |
| L4 | Re-POST du rejeu | `created: 0`, aucune ligne RESOLVED modifiée (même `sum(net_return_pct)`, même `max(updated_at)`) |
| L5 | psql, invariants de mesure (tous à 0) : net ≠ brut − coûts ; MFE ou MAE < 0 ; brut > MFE ou −brut > MAE en intraday ; `entry_at < detected_at` ; sortie intraday un autre jour NY | 0 partout ; `radar_signals` inchangée |
| L6 | `GET /api/cron/setups` hors fenêtre puis `?force=true` | `job_heartbeats` : appel tracé, puis succès + durée + compteurs ; un setup créé apparaît en 6 lignes `signal_outcomes` source SETUPS |
| L7 | `GET /api/admin/health` avec token | `ops.yahoo.rateLimited = 0` et identité `alert-desk`, `ops.optionsChain.lastOkAt` non nul après L6, `ops.intraday`, `ops.jobs` |

Si Yahoo renvoie « source indisponible » partout : sonder l'identité avant de soupçonner l'IP (`node` + `fetch` avec et sans `User-Agent`), le quota est par IP **et** par User-Agent.

## Recommandations (après toute évolution de lib/rules, lib/setups ou du scanner)

| # | Action | Attendu |
|---|--------|---------|
| R1 | Contrôles purs : `check-rules-study.ts`, `check-replay.ts`, `node --experimental-strip-types test/check-candles.mjs` | tout passe |
| R2 | `POST /api/admin/rules-study` sans token, puis avec | 401, puis `summary.rules = 21`, `summary.errors = []`, un classement ; ~15 s |
| R3 | `GET /api/cron/setups?force=true` | `timings` par phase (≈ 70 s à froid, dont 60 d'attente sur le calendrier des résultats ; < 10 s ensuite) ; chaque signal créé porte « RECOMMANDATION » ou « observation » |
| R4 | psql `setups` | `recommended = true` uniquement pour les règles au verdict VALIDEE, avec `evidence` ; les autres ont `notified_at` nul |
| R5 | `delete from app.rule_studies` (dev) puis re-scan forcé | l'étude est recalculée à la volée, la table est de nouveau pleine |
| R6 | `/`, `/setups`, `/classement` sans session | 307 vers /login |

Ne JAMAIS ajuster un seuil, un plan ou `STUDY_PROTOCOL` pour faire passer une règle : invariant 9.

## Après

- Supprime toute route `tmp-*` créée pour le test, kill les serveurs que TU as lancés.
- Rapporte chaque ligne attendu/observé avec ✓/✗ — jamais « tout marche » sans le tableau.
