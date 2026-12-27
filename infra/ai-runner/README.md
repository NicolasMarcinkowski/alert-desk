# Idées IA sur abonnement

Ce service facultatif fait tourner le passage du matin des idées IA sans clé
d'API : il utilise Claude Code et Codex en ligne de commande, connectés chacun
à l'abonnement de leur titulaire. Sans le fichier `ai-runner.env` sur le NAS,
rien de tout cela n'est installé.

## Ce qu'il fait

Toutes les cinq minutes, il demande à l'application si un passage est à faire
(jours de semaine, de 7 h 30 à 9 h 30 à New York, une fois par jour et par
modèle). Si oui, il réserve l'essai auprès de l'application, qui lui rend la
consigne, la donne au modèle, et rapporte la réponse. L'application la contrôle
et l'enregistre exactement comme en mode API. La réservation garantit un seul
appel même si deux lanceurs tournent, et c'est l'application qui compte les
essais du jour : redémarrer le lanceur n'en donne pas un de plus.

Chaque consultation vaut signe de vie pour le fournisseur concerné. Le lanceur
y joint ce qu'il sait de lui-même : les fournisseurs qu'il sert et si leur
ligne de commande est connectée, un oui ou un non, jamais la sortie de la
commande, qui nomme le compte. Réglages › Santé et Signaux › Idées IA montrent
cet état, et « contact perdu » après 16 minutes de silence. Une ligne de
commande déconnectée ne réserve aucun essai et n'appelle aucun modèle. Un appel par jour et par modèle, environ
4 500 jetons en entrée et 1 500 en sortie (mesuré le 26 décembre 2026).

Les deux lignes de commande tournent sans outil, dans un dossier vide, avec un
environnement réduit : elles ne reçoivent ni le jeton de l'application, ni une
clé d'API. Une clé d'API présente ferait facturer l'appel au lieu de
l'abonnement.

Le mode API reste disponible : si `ANTHROPIC_API_KEY` est renseignée dans
`.env`, l'application appelle Claude elle-même à 7 h 30 et le lanceur n'appelle
plus Claude du tout : chaque fournisseur n'a qu'une voie d'appel, fixée par la
configuration. Un passage en échec sur abonnement n'est jamais rejoué sur
l'API payante, ni l'inverse. Codex reste toujours sur le lanceur.

## Activation

1. Dans `/volume1/docker/alert-desk/.env`, ajouter `IDEAS_RUNNER_TOKEN` avec
   une valeur aléatoire (`openssl rand -hex 32`). Ce jeton ne donne accès
   qu'à la consigne et au dépôt d'une réponse, pas au reste de
   l'administration. Le faire AVANT l'étape 3 : sans lui, le déploiement
   s'arrête.
2. Sur une machine avec navigateur, lancer `claude setup-token` et copier le
   jeton affiché (valable un an, lié à l'abonnement).
3. Sur le NAS, créer `ai-runner.env` avec des droits 600 :

   ```
   CLAUDE_CODE_OAUTH_TOKEN='le-jeton'
   # Facultatif :
   # AI_PROVIDERS=claude,codex
   # CLAUDE_MODEL=opus
   # CODEX_MODEL=gpt-6.3-astra
   # CODEX_EFFORT=medium
   ```

4. Relancer Build & Deploy sur main, ou sur le NAS :

   ```sh
   cd /volume1/docker/alert-desk
   docker compose -f docker-compose.prod.yaml -f infra/ai-runner/compose.yaml up -d --build
   ```

5. Connecter Codex depuis le NAS (connexion par code, à activer d'abord dans
   les réglages de sécurité de ChatGPT). Ne pas copier le fichier `auth.json`
   d'une autre machine : ses jetons se renouvellent et deux machines se les
   invalideraient.

   ```sh
   docker compose -f docker-compose.prod.yaml -f infra/ai-runner/compose.yaml run --rm ai-runner codex-login
   ```

6. Vérifier :

   ```sh
   docker compose -f docker-compose.prod.yaml -f infra/ai-runner/compose.yaml run --rm ai-runner check
   docker compose -f docker-compose.prod.yaml -f infra/ai-runner/compose.yaml logs --tail 30 ai-runner
   ```

7. Dans l'application, cocher « Idées IA à l'essai » dans Réglages ›
   Notifications. Tant que personne n'est inscrit, aucun modèle n'est appelé.

Pour un passage immédiat hors créneau, il faut le jeton d'administration :

```sh
docker compose -f docker-compose.prod.yaml -f infra/ai-runner/compose.yaml run --rm -e ADMIN_TOKEN="$ADMIN_TOKEN" ai-runner once all --force
```

Les résultats se lisent dans Signaux › Idées IA, un bloc par modèle, et dans
le Laboratoire sous les clés `idee_ia_claude` et `idee_ia_codex`.

## Limites et points à connaître

- Quota épuisé ou connexion expirée : le passage est noté en échec. Signaux ›
  Idées IA en montre la nature et le geste utile, jamais le message brut du
  fournisseur, qui reste en base et dans les journaux du lanceur. Trois essais
  au plus par jour, comptés par l'application ; aucun après un refus du service
  (limite d'usage, plus de crédits supplémentaires, accès refusé). Un essai
  réservé resté sans réponse dix minutes est repris.
- Retirer un fournisseur de `AI_PROVIDERS` le désactive : l'application
  l'affiche « désactivé sur le lanceur », pas en panne, et ne l'appelle par
  aucune autre voie.
- Codex dans Docker : son bac à sable peut être refusé par le noyau. Aucune
  commande n'est nécessaire à ce passage ; si Codex refuse malgré tout de
  démarrer, ajouter `CODEX_SANDBOX=danger-full-access` dans `ai-runner.env`.
  Le conteneur reste alors la seule barrière : à éviter si possible.
- Versions figées dans le `Dockerfile`. Avant de les monter, vérifier
  `claude --help` et `codex exec --help` : la documentation annonce qu'un mode
  minimal de `claude -p`, qui ne lit pas le jeton d'abonnement, pourrait
  devenir le défaut.
- Conditions d'utilisation. `claude setup-token` est documenté pour les
  scripts ; les conditions grand public d'Anthropic restreignent par ailleurs
  l'accès automatisé hors des cas « explicitement permis », et aucune phrase
  ne tranche le cas d'un passage planifié personnel. La documentation de Codex
  dit que la clé d'API est le choix normal pour l'automatisation et réserve la
  connexion par abonnement aux automatisations privées de confiance. Ici : un
  seul utilisateur, sa machine, un appel par jour et par modèle, aucun ordre
  passé. Le titulaire des comptes décide ; le mode API lève le doute.
- Chez OpenAI, une fois la limite atteinte, des crédits déjà achetés peuvent
  être consommés automatiquement.

## Désactivation

```sh
docker compose -f docker-compose.prod.yaml -f infra/ai-runner/compose.yaml stop ai-runner
mv ai-runner.env ai-runner.env.disabled
```

## Avis Opportunités sur le même abonnement Codex

Le mode loop sert aussi les avis immédiats si Codex figure dans AI_PROVIDERS et si OPPORTUNITIES_RUNNER_TOKEN est défini dans le .env de Compose. Garder le port 8787 interne au réseau Docker. Utiliser un secret distinct des jetons des idées et de toute clé API. La connexion Codex doit être de type chatgpt dans auth.json. Les avis utilisent gpt-5.4-mini avec effort low indépendamment du modèle des idées. Deux appels simultanés au maximum, sans file ni reprise. Une indisponibilité laisse la fiche sans avis. Voir [le pilote](../../docs/opportunites.md) pour les modes et plafonds.
