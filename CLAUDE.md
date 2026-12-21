# Alert Desk — guide pour Claude Code

Tracker de trading self-hosted. Saisie manuelle d'ordres = flux de base ; IBKR (Flex Web Service) = connecteur optionnel. ≤5 utilisateurs, un seul conteneur en prod (NAS UGREEN, port hôte 3020).

## Commandes

```bash
docker compose up -d        # Postgres 18 dev — port hôte 5433 (5432 = team-lol-stats)
yarn dev                    # port 3000 (3001+ si occupé — vérifier la sortie)
yarn build && yarn lint     # à faire passer avant tout commit
yarn prisma migrate dev     # après modif du schéma
yarn prisma:generate        # régénère le client + index.ts re-export
```

⚠️ **Après `prisma generate`, redémarrer `yarn dev`** : le serveur garde l'ancien client en mémoire (erreurs `Cannot read properties of undefined` ou `Unknown field`).

⚠️ **Turbopack dev : tout `/api/cron/*` renvoie 404 en `yarn dev`** (intraday compris — bug du dev server, pas du code). Tester les routes cron sur un build prod : `yarn build && npx next start -p 3004`.

## Architecture (src/)

- `lib/manual-orders.ts` — saisie manuelle : exécutions sur comptes `broker=MANUAL` uniquement, puis reconcile + round-trips.
- `lib/flex/` — client Flex IBKR (SendRequest/GetStatement, backoff 1019) + parser XML (deux dialectes) + timezones.
- `lib/sync/` — orchestrateur (SyncRun, cooldown, mutex, sweep), import idempotent (`dedupeKey`), `reconcile.ts` (positions : snapshot autoritaire + intraday estimé), `round-trips.ts` (builder + P&L PRU moyen pour source MANUAL).
- `lib/marketdata/` — providers (Finnhub live si clé, Yahoo différé fallback), registry par priorité, cache mémoire (EventEmitter), rate limiter. `yahoo-chart.ts` = transport Yahoo chart **partagé** (query1→query2, limiteur 20/min, disjoncteur 429 — tout nouvel appel chart passe par là) ; `bars.ts` = bougies journalières (parseur avec dédup par jour UTC, range 2 ans) + `bar-cache.ts` pour les alertes d'analyse technique ; `intraday-bars.ts` = bougies 5 min **sans** dédup (radar — le parseur journalier écraserait l'intraday).
- `lib/indicators/` — SMA/EMA/RSI (Wilder)/ATR/highest/lowest/stdev/realizedVol/streak, fonctions pures (aucune I/O). Alertes indicateur (RSI, croisement MM = vrai franchissement veille→live, cassure plus-haut/bas N j) évaluées dans `alert-evaluator.ts` sur bougies, clôture du jour = dernier cours live. Les conventions `closesWithLive`/`completedBars` vivent dans `lib/marketdata/bar-series.ts` (partagées évaluateur + scanner — ne jamais dupliquer).
- `lib/setups/` — scanner de signaux options du playbook (5 stratégies mécaniques sur SPY/QQQ/NVDA/AAPL/MSFT/META) : `strategies.ts` (évaluateurs purs, paramètres FIGÉS — toute retouche invalide le paper tracking accumulé), `replay.ts` (mesure d'issue pure : modes d'entrée signal_close/next_open/level_cross, stop avant target, gap traversant tarifé à l'ouverture), `scanner.ts` (I/O : bougies fraîches jamais le bar-cache, anti-cumul en base, notifications avec retry), `market-hours.ts` (clôture US DST-aware). Cron `/api/cron/setups` (NAS toutes les 15 min ~19:00–21:30 UTC, la route garde ses 25 dernières minutes de séance), page `/setups`, table `setups` (signaux + issues en R). Earnings fail-closed via `lib/marketdata/earnings.ts` (date inconnue = signal single-name bloqué). Capital utilisateur (`users.capital`) via `/api/settings` + onglet Trading de /reglages.
- `lib/radar/` (Codex, déc. 2026) — scanner de figures de bougies intraday sur 20 titres US : `patterns.ts` (pur : 10 figures, agrégation 5/15/60/390 min, score de confluence /100, simulation à 1 h), `sources.ts` (série 5 min en mémoire par symbole : 1mo au premier fetch puis 5d fusionnés, bougies terminées uniquement ; titres Finnhub), `worker.ts` (timer in-process toutes les 5 min en séance, **actif en prod seulement** sauf `RADAR_ENABLED=1` ; tables `radar_scans/radar_signals/radar_budget/radar_subscriptions` ; une notification par symbole+clôture via `dispatchToUser`), `analysis.ts` (résumé OpenAI optionnel, plafond atomique 500 appels/mois). Page `/radar`. Incrémenter `strategyVersion` dans `patterns.ts` si la sélection, le score ou la simulation changent. Préserver la résolution des signaux en attente selon leur règle initiale. Périmètre distinct de `lib/setups` : radar = figures intraday multi-titres, setups = playbook options journalier à paramètres figés — ne pas fusionner les deux moteurs de backtest.
- `lib/outcomes/` (lot 1 « labo », déc. 2026) — issues de signaux UNIFIÉES radar ∪ setups. `types.ts` = contrat (`SignalInput`, règles d'entrée `signal_close`/`next_open`/`level_cross`, horizons 15m/1h/close/1d/5d/20d, `EXECUTION_VERSION`) ; `measure.ts` = **l'unique** fonction pure de mesure (sortie à horizon fixe, même séance NY pour l'intraday, trou = INSUFFICIENT_DATA jamais extrapolé, MFE/MAE bornées à 0, net = brut − coûts en bps) — un second moteur de mesure est interdit, un moteur ne fournit que sa règle d'entrée ; `repository.ts` = `registerSignal` (une ligne PENDING par horizon, régime figé à la détection) + `resolvePendingOutcomes` (nightly pour tout, cycle radar pour 15m/1h seulement — les bougies journalières ne sont tirées que pour les horizons en séances) + `spyDailyBars()` (SPY journalier via bar-cache, point d'accès commun pour le régime) ; `statistics.ts` (Codex, pur : Wilson 95 %, groupage) ; page `/labo` (lecture seule, effectifs < 30 marqués). `detectedAt` = instant de détection EFFECTIVE, jamais la fin de bougie. Table `signal_outcomes`. Une règle qui change ⇒ on incrémente `strategyVersion` ou `EXECUTION_VERSION`, on ne recalcule jamais.
- `lib/marketdata/intraday-store.ts` — table `intraday_bars` (5 min, séance régulière, bougies TERMINÉES uniquement, Decimal, rétention 2 ans purgée par nightly). Alimentée par le radar à chaque fetch ; seule mémoire longue des backtests (Yahoo ne sert que 60 j). `regime.ts` — régime de marché pur (SPY ≥ SMA200 → BULL/BEAR, vol réalisée 20 j > 20 % → HIGH_VOL, < 200 clôtures → UNKNOWN), seuils FIGÉS, calculé avec les seules clôtures antérieures au jour NY du signal.
- `infra/ibkr/` — passerelle IB Gateway **facultative** sur le NAS (SPY/QQQ en barres 5 s pour le seul compte `IBKR_OWNER_EMAIL`, route `/api/market/ibkr`, bandeau dashboard) ; déployée par le workflow mais active seulement si `ibkr.env` existe sur le NAS. Voir `infra/ibkr/README.md`.
- `lib/options/` (palier 2) — `black-scholes.ts` (greeks purs depuis l'IV) + `analysis.ts` (GEX par strike + gamma flip, put/call, IV ATM, murs d'OI, max pain ; convention dealer heuristique documentée ; `dataDate` = jour de bourse de la donnée via regularMarketTime, `asOf` = heure du fetch — ne pas confondre) + `snapshot.ts`/`iv-rank.ts` (photo nightly en table `options_snapshots`, IV rank en percentile après ≥ 60 séances, injecté dans les conseils d'option du scanner). Données via `marketdata/options-chain.ts` (Yahoo v7, handshake cookie+crumb, cache EOD, `null` si indispo, bid/ask conservés par jambe). Vue read-only `/options` (SPY/QQQ) + alertes options (IV_ABOVE/BELOW, PUT_CALL_ABOVE, GAMMA_FLIP_NEAR) évaluées sur l'analyse cachée + spot live (dormantes si chaîne indispo). ⚠️ EOD + heuristique, pas de signal garanti ; fetch Yahoo fragile (crumb + throttling IP).
- `lib/engine/` — moteur in-process démarré par `instrumentation.ts` : souscriptions (positions ∪ alertes ∪ watchlists), hub SSE (ticks coalescés ~300 ms, **filtrés par utilisateur** via user-symbols), évaluateur d'alertes (positions clées par compte+instrument), re-priming REST quotidien du prevClose des symboles websocket. Côté client, `useLiveQuotes` partage UNE connexion EventSource par onglet.
- `lib/db/queries.ts` + `lib/db/analytics.ts` — lectures des pages (server components).
- `app/api/` — REST ; session scopée par `session.user.id`, cron via `CRON_SECRET`, admin via `ADMIN_TOKEN` (Bearer, fail-closed, timing-safe). `api/export/{round-trips,executions}` = CSV (BOM UTF-8, filtre `?from&to`, P&L net base) via `lib/export/csv.ts` (pur).
- `src/proxy.ts` — filet « tout privé par défaut » (cookie de session requis hors /login, /api/auth, /api/cron, /api/admin) ; la vraie vérif reste layout `(app)` + `requireSession` (PrismaAdapter ⇒ pas d'`auth()` en edge).

## Invariants — à ne jamais casser

1. Montants/prix/quantités : `Decimal` en DB (strings vers Prisma), jamais Float.
2. Annotations journal (`strategy/tags/notes/rating` des round_trips) : **upsert-only**, elles survivent aux ré-imports.
3. Le relevé Activity IBKR **enrichit et écrase** l'intraday ; `fifoPnlRealized` IBKR ne se recalcule jamais (sauf source MANUAL : PRU moyen, matérialisé dans le même champ).
4. Alertes : fire atomique (`updateMany where state=ARMED`) ; l'état FINAL (COOLDOWN pour AUTO) est écrit **avant** le dispatch — la notification part après l'écriture d'état, mais un crash pendant l'envoi ne doit jamais laisser une règle AUTO bloquée en TRIGGERED ; `AUTO_ON_RECROSS` exige une observation fausse avant réarmement.
5. Ordres manuels uniquement sur comptes MANUAL (le snapshot IBKR écraserait la réconciliation).
6. Schéma Prisma : colonnes snake_case via `@map` (une colonne oubliée = bug silencieux, cf. rearm_mode).
7. DA : vert `#22C55E`/rouge `#EF4444` réservés au P&L (jamais pour des statuts UI — utiliser accent/ambre) ; toute valeur de marché porte un badge de fraîcheur LIVE / ~15 MIN / EOD / **FIGÉ** (SSE coupé ou cours plus vieux que 30 min : `marketFreshness`/`isQuoteStale` dans `FreshnessBadge`) ; réalisé et latent jamais fusionnés.
8. Singletons process (moteur, cache, hub SSE, chaînes sync) : gardés par `globalThis` (hot-reload dev).

## Variables d'env (mêmes noms que palato-scoring / team-lol-stats)

`DATABASE_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `GOOGLE_CLIENT_ID/SECRET`, `ALLOWED_EMAILS` (allowlist fail-closed), `APP_ENCRYPTION_KEY` (AES-256-GCM, 32 octets base64), `CRON_SECRET`, `ADMIN_TOKEN`, `FINNHUB_API_KEY`, `TELEGRAM_BOT_TOKEN`, `POSTGRES_*` (compose prod). Optionnels : `RADAR_OPENAI_KEY` (résumés IA du radar), `RADAR_ENABLED=1` (radar en dev) / `RADAR_DISABLED=1` (coupe partout), `IBKR_OWNER_EMAIL` (passerelle IBKR). `trustHost` est dans le code (auth.ts), pas en env.

## Vérification (E2E via routes admin + contrôles numériques des fonctions pures)

`test/checks/check-*.ts` (~80 assertions à valeurs calculées à la main : indicateurs, parseur de bougies, rejeu des setups, stratégies, IV rank) — exécutables sans build : `node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/checks/check-replay.ts`. À relancer après toute modif de `lib/indicators`, `lib/setups`, `bars.ts`, `iv-rank.ts`, `lib/outcomes/measure.ts` ou `regime.ts` (`check-outcomes.ts`).

Radar (Codex) : `node --experimental-strip-types test/check-radar.mjs` et `node test/check-skill-radar.mjs` (hors-ligne, aussi en CI `skills-review.yml`) ; `node scripts/check-alert-desk-skills.mjs` dit quelles skills Codex relire après un changement.

Skill dédiée : `/verify-app`. En bref : fixture `test/fixtures/activity-flex-sample.xml` importable via `POST /api/admin/import-xml` (idempotence attendue : 2ᵉ import = 0 insertion) ; quotes synthétiques via `POST /api/admin/inject-quote` (déclenche SSE + alertes) ; état moteur via `GET /api/admin/health` ; données de test appartenant à `test-user-1` (invisible pour les vrais users). `ADMIN_TOKEN` est dans `.env`.

## Déploiement

Push sur `main` → GitHub Actions → GHCR → SSH NAS (`/volume1/docker/alert-desk`, `docker-compose.prod.yaml`). Crons NAS : `/api/cron/intraday` (15 min, heures marché US), `/api/cron/setups` (15 min, ~19:00–21:30 UTC — la route ne travaille que dans les 25 dernières minutes de la séance, DST gérée), `/api/cron/nightly` (~08h Paris, inclut la capture `options_snapshots`) et `scripts/backup.sh` (~03h, pg_dump compressé + rotation — annotations & ordres manuels non rejouables ; restore via `scripts/restore.sh`). Reverse proxy : ne pas bufferiser `/api/stream` (SSE).

## Codex (OpenAI) et skills `.agents/skills/`

`AGENTS.md` est un **lien symbolique vers ce fichier** : une seule source de vérité pour Claude Code et Codex. Les skills Codex (en français) vivent sous `.agents/skills/` et renvoient ici pour les invariants.

| Compétence | Quand l'utiliser |
|---|---|
| `alert-desk-plateforme` | Architecture, écrans, import Flex, prix, incidents fonctionnels |
| `alert-desk-radar` | Figures, durées de bougies, score, éligibilité (`references/figures.md`, rejeu hors-ligne `scripts/expliquer.mjs`) |
| `alert-desk-options` | Chaînes, scénarios, échéances, risques |
| `alert-desk-deploiement` | GitHub Actions, NAS, migrations, vérification de production |
| `alert-desk-amelioration` | Évaluation des stratégies, maintenance des connaissances |

Après une évolution fonctionnelle : lancer `node scripts/check-alert-desk-skills.mjs` et corriger les consignes devenues fausses dans le même lot. Séparer travaux locaux préexistants, fichiers de la tâche et changements réellement déployés ; aucun secret ni donnée de compte dans ces documents. Une revue automatique ne vaut pas autorisation de publier.

## Pistes v2 (cadrées dans le plan initial)

Gateway IBKR live (ib-gateway docker, 2FA hebdo) = nouveau provider à préfixer dans `marketdata/registry.ts` ; nouveaux brokers = valeur d'enum `BrokerType` + module de sync (skill `/new-broker`) ; import CSV Trade Republic ; greeks/IV ; groupement multi-legs ; slippage alerte→entrée (lien AlertEvent→RoundTrip).
