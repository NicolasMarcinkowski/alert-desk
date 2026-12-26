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
| R6 | `/`, `/setups`, `/setups?tab=regles` sans session | 307 vers /login |

Ne JAMAIS ajuster un seuil, un plan ou `STUDY_PROTOCOL` pour faire passer une règle : invariant 9.

## Plans suivis et alertes (après toute évolution de lib/plans, de l'évaluateur d'alertes ou de round-trips.ts)

Contrôles purs : `check-plans.ts`, `check-plan-risk.ts`, `check-brief.ts`, `check-estimate.ts`, `check-black-scholes.ts` et `check-annotations.ts`. Les routes `/api/plans` exigent une session : pour le scénario réel, route temporaire `src/app/api/admin/tmp-plans/route.ts` (ADMIN_TOKEN) qui appelle `parsePlan`, `originError`, `createPlan`, `closePlan`, `deletePlan`, `runPlanUpkeep` et `addManualExecution` pour `test-user-1`. Titres fictifs (ZZPLAN…) pour ne croiser aucune vraie règle ; `fxRateToBase: 1` sur les ordres pour éviter un appel de change.

| # | Action | Attendu |
|---|--------|---------|
| P1 | Règle AUTO seedée ARMED, `inject-quote` sous puis au-dessus du seuil, deux fois | 1 événement, état COOLDOWN directement, pas de double tir |
| P2 | Règle AUTO seedée TRIGGERED, règle ARMED à `expires_at` passé, puis rechargement | la première repasse COOLDOWN puis se réarme, la seconde passe DISABLED et ne tire jamais |
| P3 | `inject-quote` ZZPLAN 150,5 puis plan call 150, objectif 160, stop 140 | plan OPEN, `entry_spot` 150,5, deux règles MANUAL `managedBy: plans`, fin à 22:00 UTC le jour d'échéance ; un objectif à 149 est refusé « objectif déjà franchi » |
| P4 | `inject-quote` 161 puis 162 | un seul événement, message terminé par « objectif atteint, vendre » |
| P5 | Achat manuel du même contrat, entretien, puis vente, entretien | plan relié au trade, puis CLOSED à la date du trade, ses règles supprimées ; un trade déjà clos avant la déclaration n'est jamais rattaché |
| P6 | Échéance passée ; date limite à aujourd'hui (deux entretiens) ; « J'ai vendu » deux fois ; suppression | EXPIRED et règles supprimées ; `exit_by_notified_at` identique aux deux passes ; `ok` puis refus ; plan et règles supprimés |
| P7 | Achat de 10 titres, annotations posées en SQL, puis achat antidaté de 5 | un seul trip, nouvel identifiant, quantité 15, annotations intactes ; un plan rattaché à l'ancien trip suit le nouveau |
| P8 | `/api/plans` (POST, PATCH, DELETE) et `/api/plans/context` sans session | 401 |
| P9 | `riskContext` puis `orderNumbers` et `checkRules` sur un call 150, 2 contrats à 5,30, objectif 160 (route temporaire, capital de test 50 000) | débours 1 060, seuil 155,30, gain 940 ; règle « un plan par titre » non tenue dès qu'un plan est ouvert sur le titre |
| P11 | `inject-quote` 151,2 puis plan call 150 à 21 jours, prime 6,38, sorties sur prime +100 % / −50 % (vraie route, session de test) | `entry_iv` proche de 0,40 ; deux règles de prix à `params.option`, seuils 12,76 et 3,19, fin 7 jours avant l'échéance ; cours 158 : rien ; 163 puis 164 : un seul événement « prime estimée … ≥ 12.76 » ; 142 : un événement sur la perte acceptée |
| P12 | Mêmes sorties sur prime avec une échéance à 5 jours, puis un strike à 170 | 400 « sorties sur prime indisponibles » avec la raison ; sans sortie sur prime, le plan est créé avec `entry_iv` nul |
| P13 | Six fois : `inject-quote` du sous-jacent puis du symbole OCC du contrat (prime « réelle »), à 20 s d'intervalle | la carte affiche « écart mesuré x % », ou le tampon « Estimation peu fiable » au-delà de 15 % |
| P10 | `sendMorningBriefs(now)` avec un canal factice : samedi, lundi 8 h 30, 9 h 35, 8 h 50 deux fois, brief désactivé, réactivé | `brief_sent_day` ne change qu'à 8 h 50 un jour de semaine, une seule fois, et jamais si le brief est désactivé |

## Recalage de la volatilité et calendrier macro

Contrôles purs : `check-estimate.ts` (recalage), `check-macro-calendar.ts`, `check-brief.ts`. Scénario réel par une route temporaire `src/app/api/admin/tmp-recal/route.ts` (ADMIN_TOKEN) qui appelle `recalibratePlans({ now, force, fetchChain })` — `fetchChain` rend une chaîne factice, ou est omis pour interroger la vraie chaîne — et `buildBrief((await briefInput("test-user-1", now)).input)`.

| # | Action | Attendu |
|---|--------|---------|
| V1 | Plan NVDA 140 C à 20 jours avec sorties sur prime (vraie route `POST /api/plans`), puis recalage forcé un lundi avec une chaîne factice : cours 143, contrat à 7,90 / 8,10, 18 jours avant l'échéance | `current_iv` 0,509885, `iv_day` du lundi ; `params.option.iv` des deux règles sur prime à la même valeur, règles de niveau intactes |
| V2 | Même jour une seconde fois ; puis le lendemain : fourchette 7 / 9, données de la veille, autre échéance servie, 25 / 25,40 | `[]` ; puis quatre refus motivés, plan inchangé |
| V3 | Sans forcer, dans le créneau, chaîne indisponible : à T, T + 1 min, T + 31, T + 62, T + 93 min ; puis à 15 h de New York | un essai, rien, un essai, un essai, rien (trois essais par jour) ; rien hors créneau |
| V4 | Vraie chaîne, `now` au dernier jour de bourse à 16 h 45 de New York, `force` | volatilité recalée ou refus motivé (constat du 26 déc. 2026, un samedi : la fourchette de clôture est encore servie) |
| V5 | Brief avec `now` la veille d'une annonce (7 janv. 2027, 13 h 50 UTC) | première ligne « Macro : emploi US ven. 14:30 (heure de Paris) » |
| V6 | Bandeau : dans la page, décaler l'horloge (`Date.now = () => vrai() + écart`) vers un jour d'annonce et attendre 16 s | « Emploi 14:30 » en ambre après l'état de la séance ; à 375 px de large, l'heure de New York et SPY lui cèdent la place |

## Primes réelles de la passerelle IBKR (lot C)

Contrôle pur : `check-real-quotes.ts`. Tests du service Python : les deux commandes Docker de `infra/ibkr/README.md`. Scénario local SANS passerelle : lancer le serveur de test avec `IBKR_OWNER_EMAIL=test@alert-desk.local`, `IBKR_QUOTES_FILE` et `IBKR_WANTED_FILE` pointés vers le dossier temporaire, puis jouer la passerelle en écrivant le fichier de cotations (`{"options": {"<symbole OCC>": {"bid", "ask", "ts": maintenant en ms}}}`, écriture puis renommage).

| # | Action | Attendu |
|---|--------|---------|
| Q1 | Plan NVDA 140 C avec sorties sur prime +50 % / −30 % (prime 7,50) par la vraie route | en quelques secondes, le fichier des contrats demandés porte `NVDA270115C00140000` (`expiry` en `yyyymmdd`, `right` C) |
| Q2 | Cotation 7,90 / 8,10 fraîche ; `GET /api/plans/quotes` avec la session | `mid` 8 ; la carte affiche « Cotée 8,00 $US +6,7 % (7,90 / 8,10) LIVE » ; un contrat non suivi du fichier n'est pas rendu |
| Q3 | 3 / 7 fraîche (milieu sous le stop) ; 11,30 / 11,50 vieille de 61 s | `mid: null` puis `{}` ; aucune alerte (retour à l'estimation) |
| Q4 | 11,30 / 11,50 fraîche, sans nouveau tick du sous-jacent ; puis 5,00 / 5,20 | « prime cotée 11.40 ≥ 11.25 », puis « prime cotée 5.10 ≤ 5.25 » |
| Q5 | Plan clos | fichier des contrats demandés vide |
| Q6 | Même scénario, serveur relancé avec un autre `IBKR_OWNER_EMAIL` | `/api/plans/quotes` → 403, fichier jamais écrit, aucune alerte malgré la cotation |

Jamais vérifié sur une vraie passerelle (il faut le compte, la double authentification et l'abonnement OPRA) : à faire en séance sur le NAS, voir `infra/ibkr/README.md`.

## Notification des recommandations

Route temporaire qui appelle `retryPendingNotifications` (à exporter le temps de l'essai) et pose un canal Discord pour `test-user-1` vers un faux webhook local (`seal(JSON.stringify({ webhookUrl }))`) ; fausse recommandation = copie SQL d'un signal avec `recommended = true`. Vérifier d'abord qu'AUCUN vrai canal n'existe en base de dev (`notification_channels`), sinon un vrai message partirait. Attendu : sans canal ou canal en erreur (trois tentatives) → `notified_at` reste nul ; canal rétabli → daté, un seul message ; signal de plus de 24 h → plus tenté.

## Idées IA (après toute évolution de lib/ideas)

Contrôle pur : `check-ideas.ts`. Le modèle se remplace par une réponse factice : `runIdeas({ force: true, propose })` depuis une route temporaire `src/app/api/admin/tmp-ideas/route.ts` (ADMIN_TOKEN). Aucune clé n'est nécessaire, aucun appel réel ne part.

| # | Action | Attendu |
|---|--------|---------|
| I1 | `POST /api/admin/ideas` sans jeton, puis avec, sans `ANTHROPIC_API_KEY` | 401, puis `{status: "skipped", detail: "clé ANTHROPIC_API_KEY absente"}` |
| I2 | `{"dryRun": true}` (une à deux minutes à froid : 20 appels Yahoo et le calendrier des résultats) | `prompt.user` porte le régime et un tableau de 20 titres |
| I3 | Réponse factice de quatre idées bâties sur ce tableau : deux valides, une entrée à 2,5 ATR, un titre inconnu ; `users.ai_ideas` vrai pour `test-user-1` | `kept: 2`, deux refus motivés ; `idea_runs` DONE ; deux `ideas` ; deux règles `managedBy: ideas` (MANUAL, fin à 22:00 UTC le dernier jour) ; 12 lignes `signal_outcomes` source IDEAS, `level_cross`, `idee_ia` v1 |
| I4 | Second passage le même jour ; réponse qui lève une erreur (autre jour via `now`) puis relance ; réponse « refused » | `skipped` « déjà fait » ; ERROR puis DONE ; REFUSED |
| I5 | `inject-quote` sous puis au-dessus du niveau d'entrée, deux fois | un seul événement, message terminé par « Idée IA à l'essai : … » ; `/alertes` propose « J'ai suivi » pré-rempli, le plan créé affiche l'origine « Idée IA à l'essai » |

L'appel réel au modèle en mode API (`model.ts`) ne se vérifie qu'avec une clé : `POST /api/admin/ideas` avec `{"force": true}`, un appel facturé.

Lanceur sur abonnement (`infra/ai-runner/run.mjs`, sans dépendance, tourne aussi sur le poste) : serveur de test lancé avec un `IDEAS_RUNNER_TOKEN` jetable et `users.ai_ideas` vrai pour `test-user-1`.

| # | Action | Attendu |
|---|--------|---------|
| L1 | `APP_URL=http://localhost:3002 IDEAS_RUNNER_TOKEN=… node infra/ai-runner/run.mjs check` | versions et connexions des deux lignes de commande, état de l'app pour chaque auteur |
| L2 | `… run.mjs once all` hors créneau | « hors créneau », aucun appel de modèle |
| L3 | Jeton limité : mauvais jeton, mode API, `force`, réponse mal formée, autre route admin | 401, 403, `skipped` (force ignoré), 400, 401 |
| L4 | `APP_URL=… ADMIN_TOKEN=… node infra/ai-runner/run.mjs once claude --force` (UN appel réel sur l'abonnement) | `done`, ligne `idea_runs` (`claude`, modèle suivi de « (Claude Code) », jetons), idées, alertes « Idée IA à l'essai (Claude) », issues `idee_ia_claude` |
| L5 | Idem pour `codex` | `done`, ou échec enregistré avec le message du fournisseur (constat du 26 déc. 2026 : « out of credits ») |
| L6 | Créneau, réservation et essais avec horloge simulée, sans serveur : `test/check-ideas-db.mjs` sur une base éphémère (commande en tête du fichier), et le contrôle pur `check-ideas-status.ts` | dû à 7 h 30 NY un jour de semaine, plus après un passage abouti, de nouveau après un échec passager (trois essais par jour, comptés en base), plus du tout après un refus du service, jamais sans inscrit ; deux réservations simultanées : une seule obtenue ; avec `ANTHROPIC_API_KEY`, le lanceur s'entend répondre non pour Claude |
| L7 | `docker build infra/ai-runner` puis `check` dans le conteneur (`APP_URL=http://host.docker.internal:3002`) | les deux versions figées, « non connecté », app jointe |

## Voir les écrans sans compte Google

Les pages exigent une session. Pour les regarder en local sans toucher au secret du projet : un serveur de test avec un secret JETABLE, une session signée pour `test-user-1`, et Chrome sans fenêtre piloté par son protocole de débogage. Les deux scripts sont dans ce dossier.

1. Secret jetable dans le scratchpad : `python3 -c "import secrets; print(secrets.token_hex(32))" > secret.tmp`.
2. Serveur : `NEXTAUTH_URL="http://localhost:3002" ALLOWED_EMAILS="test@alert-desk.local" NEXTAUTH_SECRET="$(cat secret.tmp)" npx next dev -p 3002`. Les trois variables sont nécessaires : en https le cookie change de nom, et le rappel `jwt` refuse tout e-mail hors liste.
3. Session : `TEST_SECRET="$(cat secret.tmp)" node .claude/skills/verify-app/session-test.mjs "$PWD" > cookie.tmp`. Ce cookie (`authjs.session-token`) ouvre aussi les vraies routes avec `curl -H "Cookie: authjs.session-token=$(cat cookie.tmp)"`.
4. Chrome : `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --remote-debugging-port=9333 --user-data-dir=<dossier neuf> about:blank`.
5. Captures : `node .claude/skills/verify-app/captures.mjs 9333 cookie.tmp plan.json`, où `plan.json` liste `{path, out, w, h, full?, wait?, steps?: [{js, wait}]}`. Lire ensuite les PNG. Un champ React se remplit par le setter natif puis un événement `input`.
6. À la fin : arrêter Chrome et le serveur, supprimer `secret.tmp`, `cookie.tmp`, le profil Chrome et `.next/dev/types`, retirer les données créées.

Piège du rendu : un texte JSX contenant `&apos;` perd l'espace qui le sépare d'une balise ou d'une accolade placée juste avant sur la même ligne. Écrire ce texte dans une chaîne (`{" à l'objectif"}`).

## Après

- Supprime toute route `tmp-*` créée pour le test, kill les serveurs que TU as lancés.
- Rapporte chaque ligne attendu/observé avec ✓/✗ — jamais « tout marche » sans le tableau.
