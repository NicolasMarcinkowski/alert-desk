# Alert Desk

Tracker de trading self-hosted : **saisie manuelle d'ordres** (actions, options, autres) sans dépendre d'aucun broker, suivi quasi temps réel des positions, journal de trades, watchlist et alertes de prix avec notifications Telegram/Discord.

En option, un compte **IBKR** peut être lié pour l'import automatique des ordres via le Flex Web Service (le modèle `BrokerAccount` est extensible à d'autres connecteurs — Trade Republic n'a pas d'API officielle : saisie manuelle ou import CSV à venir).

Multi-utilisateurs (≤5, Google OAuth + allowlist), hébergé en Docker sur NAS.

## Saisie manuelle (v0)

Bouton « + Ajouter un ordre » (Positions, Journal, Dashboard) : on saisit des **exécutions** — le pipeline (positions, round-trips, analytics, quotes live, alertes) est identique pour tous les brokers. Le P&L réalisé des ordres manuels est calculé en **méthode PRU moyen** (les ordres IBKR gardent le FIFO exact du broker). Les exécutions manuelles sont supprimables depuis le détail d'un trade ; le compte « Portefeuille manuel » est créé automatiquement au premier ordre.

## Stack

Next.js 16 (App Router, full-stack) · React 19 · TypeScript · Tailwind CSS 4 · Prisma 7 (`@prisma/adapter-pg`) · Postgres 18 · Auth.js v5 (Google) · Yarn.

## Dev local

```bash
cp .env.example .env           # remplir NEXTAUTH_SECRET, GOOGLE_*, ALLOWED_EMAILS, APP_ENCRYPTION_KEY
docker compose up -d           # Postgres 18 local (port hôte 5433)
yarn install                   # génère aussi le client Prisma (postinstall)
yarn prisma migrate dev        # applique les migrations
yarn dev                       # http://localhost:3000
```

## Configuration IBKR — Flex Queries (requis au jalon M1)

Dans Client Portal IBKR → *Performance & Reports* → *Flex Queries* :

1. **Activer le Flex Web Service** (Settings → API → Flex Web Service) et générer un **token** (valable 1 an max).
2. Créer **deux** Flex Queries :
   - **Trade Confirmation Flex Query** — période « Today ». Sections : Trade Confirms (tous les champs : execID, orderID, conid, symbol, assetCategory, strike/expiry/putCall/multiplier, quantity, price, proceeds, commission, currency, fxRateToBase, dateTime, codes).
   - **Activity Flex Query** — période « Last N calendar days », N = 30 conseillé (5 au minimum : l'import est idempotent, une fenêtre large supporte plusieurs nuits manquées ; N = 365 une fois pour charger l'historique). Un intervalle jamais couvert par un relevé s'affiche en bandeau dans le Journal. Sections : Trades (**avec `fifoPnlRealized`, champ opt-in**), Open Positions, Equity Summary in Base, Cash Report, Cash Transactions, Corporate Actions, Change in NAV (dépôts/retraits).
3. Renseigner le token + les deux Query IDs dans **Réglages → IBKR** de l'app (chiffrés en base).

## Déploiement NAS

- Push sur `main` → GitHub Actions build l'image → GHCR → SSH sur le NAS → `docker compose pull && up -d` dans `/volume1/docker/alert-desk/` (secrets `NAS_HOST/USERNAME/PASSWORD/PORT`).
- Sur le NAS : créer le dossier, y copier `docker-compose.prod.yaml` + un `.env` complété (voir `.env.example`). Port hôte : **3020**.
- **Reverse proxy** (domaine HTTPS, requis pour Google OAuth) : sous-domaine → `NAS:3020`. Pour le flux SSE `/api/stream` : désactiver le buffering (`X-Accel-Buffering: no` est envoyé par l'app ; côté nginx prévoir `proxy_buffering off`, et un `read timeout` généreux).
- **Tâches planifiées** : le conteneur `alert-desk-cron` (`infra/scheduler`, livré et relancé par le workflow) appelle les routes cron avec `CRON_SECRET` — la crontab du NAS UGREEN n'est pas accessible sans root. Horaires en UTC dans `infra/scheduler/crontab` :
  - `/api/cron/intraday` toutes les 15 min, lun–ven 13 h–21 h (la route filtre `MARKET_HOURS_UTC`) ;
  - `/api/cron/setups` à :36, :46 et :56 de 19 h et 20 h (la route ne travaille que dans les 25 dernières minutes de la séance US) ;
  - `/api/cron/nightly` à 07 h 00.
  Journal : `logs/cron.log`. État : Réglages › Santé. À la main depuis le NAS : `sh scripts/cron-call.sh nightly`.

### Sonde de santé Docker

La sonde du conteneur `app` interroge `http://127.0.0.1:3000/login`, comme le workflow. Jamais `localhost` : dans l'image il se résout d'abord en `::1`, où Next n'écoute pas, et Docker affiche `unhealthy` sur un site qui répond.

Le `docker-compose.prod.yaml` du NAS n'est pas livré par le workflow. Pour y reporter cette seule ligne sans toucher aux réglages locaux (sauvegarde horodatée, validation Compose, seul `app` recréé avec les fichiers de la passerelle IBKR et du lanceur IA s'ils sont en service) :

```bash
ssh <nas> 'cd /volume1/docker/alert-desk && sh -s status' < scripts/healthcheck-ipv4.sh   # lecture seule
ssh <nas> 'cd /volume1/docker/alert-desk && sh -s apply' < scripts/healthcheck-ipv4.sh    # corrige et attend 3 contrôles réussis
ssh <nas> 'cd /volume1/docker/alert-desk && sh -s rollback' < scripts/healthcheck-ipv4.sh # remet la sauvegarde
curl -sS -o /dev/null -w '%{http_code}\n' https://<domaine>/login                        # 200 attendu
```

Essai hors ligne du script (faux docker) : `node test/check-healthcheck.mjs`.

### Sauvegarde Postgres (indispensable)

Les annotations du journal (stratégie/tags/notes/note) et les ordres saisis
manuellement n'existent **que** dans Postgres — non rejouables depuis IBKR.
Un `pg_dump` quotidien est le seul filet contre une perte de disque.

- **Chaque nuit à 02 h 00 UTC**, le conteneur `alert-desk-cron` lance
  `scripts/backup.sh` : dump `-Fc` compressé et vérifié dans
  `/volume1/docker/alert-desk/backups`, rotation à `RETENTION_DAYS` jours
  (déf. 30), journal dans `logs/backup.log`. À la main depuis le NAS :
  `cd /volume1/docker/alert-desk && BACKUP_DIR=./backups sh scripts/backup.sh`.
  Les dumps sont sur le **même volume** que `./data` : une copie hors du NAS
  reste à mettre en place.
- **Restauration** : `./scripts/restore.sh <fichier.dump.gz>` (arrête l'app
  d'abord : `docker compose -f docker-compose.prod.yaml stop app`).
- Roundtrip dump→restore vérifié (comptes et annotations préservés).

## Données de marché (M2)

- **Actions US en temps réel : Finnhub** — crée une clé gratuite sur finnhub.io (60 req/min + websocket 50 symboles) et renseigne `FINNHUB_API_KEY`. Sans clé, l'app fonctionne mais les cotations actions passent en différé best-effort.
- **Options : Yahoo Finance (non officiel, différé ~15 min)** via le symbole OCC — best effort avec disjoncteur anti-429 ; en cas d'indisponibilité, l'UI retombe sur le dernier mark EOD du relevé IBKR (badge `EOD`). La vraie source temps réel options = gateway IBKR (v2).
- Chaque valeur affichée porte un badge de fraîcheur : `LIVE` / `~15 MIN` / `EOD`.
- Flux navigateur : SSE sur `/api/stream` (session requise) ; snapshot REST sur `/api/quotes`.

## Jalons

- **M0** ✅ Socle : auth Google + allowlist, layout, Docker/CI-CD.
- **M1** ✅ Import IBKR (Flex), positions & journal.
- **M2** ✅ Données de marché live (Finnhub + SSE), P&L latent, watchlist.
- **M3** ✅ Alertes + notifications Telegram/Discord.
- **M4** ✅ Analytics, détail de trade (notes/tags/stratégie), mobile.

**v1 complète.** Pistes v2 : gateway IBKR live (ib-gateway docker, 2FA hebdo), greeks/IV, groupement multi-legs (spreads), TWR, slippage alerte→entrée, autres brokers en saisie manuelle, PWA.
