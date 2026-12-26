# Cotations IBKR sur le NAS

La livraison normale installe les fichiers dans /volume1/docker/alert-desk/infra/ibkr.
Sans ibkr.env, le workflow utilise uniquement le Compose de production existant.
Le tableau de bord historique reste disponible. Les changements de cette intégration
ne modifient ni les alertes, ni les valorisations, ni la synchronisation Flex.

## Première activation

1. Vérifier dans le portail IBKR que Market Data API Acknowledgement est validé
   pour l’utilisateur qui détient les abonnements. Vérifier aussi la compatibilité
   de l’image tierce ghcr.io/gnzsnz/ib-gateway:stable avec le processeur du NAS
   et accepter son utilisation avant de lui confier les identifiants.
2. Dans /volume1/docker/alert-desk/.env, définir IBKR_OWNER_EMAIL avec l’adresse
   Google déjà autorisée dans Alert Desk. Ne placer aucun mot de passe IBKR ici.
3. Depuis le répertoire de production, créer ibkr.env sur le NAS uniquement
   avec des droits 600. Utiliser un éditeur local et deux lignes TWS_USERID
   et TWS_PASSWORD au format NOM='valeur'. Ces secrets sont accessibles aux
   administrateurs Docker du NAS. Ne pas les envoyer sur GitHub ni dans le chat.
4. Lancer les commandes ci-dessous sur le NAS ou relancer Build & Deploy sur main.
   Valider la demande de connexion IBKR Mobile. Une autre session de trading
   peut entrer en conflit. Une réauthentification périodique peut être requise.

```sh
cd /volume1/docker/alert-desk
docker compose -f docker-compose.prod.yaml -f infra/ibkr/compose.yaml config --quiet
docker compose -f docker-compose.prod.yaml -f infra/ibkr/compose.yaml up -d --build
docker compose -f docker-compose.prod.yaml -f infra/ibkr/compose.yaml logs --tail 30 ibkr-feed
```

Vérifier sur le compte propriétaire les cours et l’heure de New York pendant
la séance normale. Les barres TRADES durent cinq secondes. Le navigateur
interroge le serveur toutes les cinq secondes. Une barre de plus de 25 secondes
est rejetée par le serveur. Hors séance, l’attente de cours est normale.
Les autres utilisateurs reçoivent HTTP 403 sur /api/market/ibkr.
Aucun port du Gateway n’est publié. Le service web lit uniquement un volume
de cotations. Les graphiques historiques restent issus de Yahoo.

## Cotations d’options des plans suivis

Le service suit aussi, en direct, les contrats d’options des plans ouverts du
compte propriétaire. L’application écrit leur liste dans le volume
market-wanted (/wanted/options.json, vingt contrats au plus), le service la
relit toutes les dix secondes et ajoute acheteur, vendeur et heure du dernier
tick dans market.json sous la clé options. Seules les données en direct sont
publiées, jamais des données différées ou gelées. L’application ignore une
cotation de plus de 60 secondes et revient alors à la prime estimée.

Prérequis côté IBKR : l’abonnement aux cotations d’options américaines (OPRA)
sur l’utilisateur de la passerelle. Sans lui, le journal du service affiche
IBKR code 354 (ou 10089 à 10091) et aucune prime n’est publiée. Le code 200
signale un contrat introuvable. Cent lignes de données simultanées sont
servies par défaut, SPY et QQQ compris.

Vérifier pendant la séance, avec un plan ouvert sur le compte propriétaire :

```sh
docker compose -f docker-compose.prod.yaml -f infra/ibkr/compose.yaml exec app cat /wanted/options.json
docker compose -f docker-compose.prod.yaml -f infra/ibkr/compose.yaml exec app cat /quotes/market.json
```

La carte du plan affiche alors « Cotée » avec la pastille LIVE à la place de
« Estimée ». Les autres utilisateurs reçoivent HTTP 403 sur /api/plans/quotes.
Si l’application ne peut pas écrire dans /wanted (journal « contrats demandés
à la passerelle IBKR »), le volume a été créé par une ancienne image : arrêter
les services, supprimer le volume market-wanted, relancer.

Tests du service, sans passerelle :

```sh
docker build -t alert-desk-ibkr:test infra/ibkr
docker run --rm -v "$PWD/infra/ibkr:/src:ro" --entrypoint sh alert-desk-ibkr:test -c "cd /tmp && cp /src/*.py . && python test_feed.py"
```

## Désactivation

Depuis le même répertoire, arrêter les services avant de désactiver le fichier.
Conserver ibkr.env.disabled avec les mêmes permissions et hors du dépôt.

```sh
docker compose -f docker-compose.prod.yaml -f infra/ibkr/compose.yaml stop ibkr-feed gateway
mv ibkr.env ibkr.env.disabled
docker compose -f docker-compose.prod.yaml up -d app
```
