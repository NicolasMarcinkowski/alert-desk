---
name: alert-desk-deploiement
description: Préparer, vérifier ou dépanner les livraisons Alert Desk entre GitHub Actions, GHCR, Docker Compose, Prisma, le NAS UGREEN et le reverse proxy. Utiliser pour les contrôles CI/CD et les retours arrière.
---

# Livrer et vérifier Alert Desk

Consulter [le guide commun](../../../CLAUDE.md) pour les invariants et le périmètre des moteurs.

Lire `.github/workflows/deploy.yml`, `Dockerfile`, `docker-compose.prod.yaml` et, pour la passerelle, `infra/ibkr/README.md`. Déterminer si la demande porte sur un diagnostic, un changement local ou une publication. Le push sur main publie le code et engage la production. Une demande de documentation ou d’inspection reste en lecture seule sur le NAS.

## Avant livraison

- Vérifier branche, remote, suivi et extraits pertinents avec `git status -sb`, `git diff --stat`, `git diff --cached --stat`, `git diff --check`. Un même fichier peut mélanger deux travaux. Préserver l’index et la copie de travail de l’utilisateur. En cas de sélection partielle, contrôler le contenu exact dans un répertoire isolé.
- Exécuter le lint ciblé, `node_modules/.bin/tsc --noEmit --incremental false` et les tests correspondant au changement. Pour Radar, lancer `node --experimental-strip-types test/check-radar.mjs` sous Node 22 compatible. Le workflow de déploiement ne constitue pas à lui seul une suite métier.
- Pour Prisma, comparer le schéma effectivement publié aux migrations incluses, régénérer le client et tester sur PostgreSQL temporaire. Vérifier la dernière sauvegarde avant une évolution sensible. `scripts/backup.sh` crée un dump compressé et applique une rotation. Réserver les essais de restauration à une cible isolée. `scripts/restore.sh` peut remplacer des données.
- Ne pas afficher les secrets des environnements, les paramètres SSH, les relevés ni les URL Flex complètes. Utiliser `config --quiet` pour contrôler Compose sans imprimer son environnement interpolé.

## Ce qui s’exécute

1. Un push sur main ou un lancement manuel déclenche Build & Deploy. Le déploiement exige la branche main. Le groupe de concurrence est alert-desk-production.
2. Buildx publie l’image sur GHCR avec les tags latest et SHA court. Le Compose de production utilise latest. En cas de doute, comparer le label de révision de l’image réellement lancée au SHA attendu.
3. Le job SSH extrait dans `/volume1/docker/alert-desk` les trois fichiers de la passerelle, compose.yaml, Dockerfile et feed.py sous infra/ibkr. Il extrait aussi infra/ai-runner (compose.yaml, Dockerfile, run.mjs), le lanceur facultatif des idées IA sur abonnement, construit et démarré seulement si `ai-runner.env` existe sur le NAS (`IDEAS_RUNNER_TOKEN` doit alors figurer dans `.env`). La passerelle partage deux volumes avec l’app : `market-quotes` (cotations, écrit par la passerelle) et `market-wanted` (contrats d’options demandés, écrit par l’app, dont l’image crée `/wanted` pour l’utilisateur 1001). Il extrait enfin infra/scheduler (compose.yaml, Dockerfile, crontab) et trois scripts (backup.sh, restore.sh, cron-call.sh) : le planificateur `alert-desk-cron`, toujours construit et démarré, appelle les routes cron et sauvegarde la base chaque nuit dans `backups/`, journaux dans `logs/`. Le Compose principal et les fichiers de secrets sont gérés séparément sur le NAS.
4. Si `ibkr.env` existe, le job ajoute le Compose de la passerelle et construit le service de cotations. Dans tous les cas, il récupère l’image app et relance les services. Le démarrage applique `prisma migrate deploy` avant Node. L’application écoute sur 3000 dans Docker et 3020 sur l’hôte selon le fichier du dépôt.
5. Le job attend que /login réponde depuis le conteneur, sur `127.0.0.1`. La sonde de santé du Compose utilise la même adresse : `localhost` se résout d’abord en `::1` dans l’image alors que Next n’écoute qu’en IPv4, et Docker affichait `unhealthy` sur un site qui répondait. Le Compose du NAS se corrige avec `scripts/healthcheck-ipv4.sh` (modes `status`, `apply`, `rollback` : sauvegarde horodatée, une seule ligne changée, validation `config --quiet`, seul app recréé avec les mêmes fichiers Compose que le workflow) ; essai hors ligne `node test/check-healthcheck.mjs`. Vérifier à part le domaine HTTPS, la session et la fonctionnalité modifiée. Les endpoints cron intraday, setups et nightly sont appelés par le conteneur `alert-desk-cron` avec CRON_SECRET (la crontab du NAS exige root) : vérifier Réglages › Santé ou `logs/cron.log` après une livraison. Le radar possède son propre timer côté Node.

## Diagnostic et retour arrière

Identifier le SHA, le run, les conclusions build et deploy, puis les réponses interne, externe et authentifiée. Pour une panne, isoler compilation, image, SSH, Compose, SQL, démarrage, DNS/TLS ou service métier. Sur le NAS, utiliser les mêmes options Compose que le workflow et limiter la lecture des logs aux lignes utiles expurgées. Le contrôle de /login ne garantit ni la réception des cotations ni le routage OAuth ni l’import IBKR.

Si la livraison doit être annulée, vérifier la compatibilité de l’ancien code avec le nouveau schéma et la disponibilité de l’image correspondante. Préférer un correctif compatible ou un revert ciblé autorisé. Une migration déjà appliquée nécessite une stratégie de données indépendante. Ne jamais supposer que changer d’image annule le SQL.

Rendre un bilan court avec version, vérifications observées, limites, actions NAS restantes et lien vers le run lorsque disponible.
