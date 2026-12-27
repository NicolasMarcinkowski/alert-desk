# Opportunités en séance · protocole v1

## Mise en route

1. Appliquer la migration `20261226170000_opportunities` avec le lot Prisma de la branche et régénérer le client. Redémarrer le serveur de développement après génération. Aucun nouveau cron.
2. Renseigner `FINNHUB_API_KEY` côté serveur. Les 20 titres du Radar utilisent les places libres de la connexion existante, derrière les abonnements personnels. Le détecteur démarre par défaut en production. `OPPORTUNITIES_ENABLED=1` l'active en développement, `0` le coupe. Conserver le Radar pour l'historique 5 minutes, les actualités et la résolution en séance.
3. Laisser `OPPORTUNITIES_OPENAI_KEY` vide pour observer gratuitement au niveau API IA. Une clé dédiée active GPT-6 Luna sur chaque événement admissible, y compris ceux que le filtre local écarte. Aucun repli sur la clé du Radar. Aucun accès de l'IA à la base, aux ordres ou au portefeuille.
4. Dans **Recherche → Opportunités → Titres, alertes personnelles et notifications**, activer les options souhaitées. Les trois cases sont indépendantes et désactivées par défaut : analyse de mes alertes, cassures sur Telegram, cassures sur Discord. Chaque canal doit aussi être configuré dans Réglages › Notifications ; une case cochée sans canal s'enregistre et rien ne part. Discord réutilise le webhook déjà enregistré. L'abonnement au Radar n'inscrit personne aux Opportunités.
5. Pour surveiller un seuil privé, créer dans Alertes une règle de prix à la hausse ou à la baisse sur un des 20 titres. Exemple fictif : NVDA ≥ 145 $. La notification habituelle conserve les canaux et le réarmement de la règle. Seul un déclenchement sur une transaction Finnhub admissible en séance crée en parallèle une fiche privée. Une alerte déjà déclenchée par le chargement REST, par une cotation différée ou hors séance ne crée donc pas de fiche. Les règles gérées automatiquement sont exclues.

## Observation

- La v1 étudie une hypothèse : le mouvement sur 5 minutes et sa force relative, puis le classement IA, améliorent-ils le rendement net moyen à une heure par rapport aux cassures brutes ? Aucun verdict de recommandation et aucun passage d'ordre.
- Le serveur conserve en mémoire les transactions Finnhub reçues dans l'ordre et âgées au plus de 5 secondes. Il observe la plage de 9 h 30 à 10 h à New York. Il faut au moins une transaction par minute, une plage non plate et au plus 5 secondes depuis la transaction précédant la première sortie stricte. Après interruption, les minutes absentes restent absentes. Une sortie sur trou de flux est écartée pour la séance. Une seule cassure par titre et jour, avant 14 h 55 NY ou 11 h 55 les demi-séances connues. Actualiser le [calendrier NYSE](https://www.nyse.com/markets/hours-calendars) pour les années suivant 2029. Les fermetures exceptionnelles ne sont pas détectées.
- Le filtre local exige une variation directionnelle supérieure à l'amplitude médiane des 20 fenêtres glissantes de 5 minutes précédentes, et supérieure dans ce sens à la variation du SPY (QQQ pour SPY). La dernière minute en cours est exclue. Les valeurs sont calculées sur les dernières transactions observées dans les minutes concernées. L'absence de référence laisse le filtre indéterminé.
- Le serveur diffuse un avis de changement via la connexion SSE partagée après enregistrement. L'écran se rafraîchit aussi toutes les 30 secondes lorsqu'il est visible. Le délai affiché va de l'horodatage de la transaction à sa détection serveur, et ne mesure aucune livraison au téléphone.
- Contrôle après 60 secondes avec 10 secondes de tolérance. Le prix doit encore être strictement au-delà du niveau, avec une nouvelle transaction fraîche. Un retour intermédiaire est possible. Le contrôle est en mémoire, une interruption laisse un état inconnu. Telegram et Discord ne reçoivent que les cassures publiques qui passent le filtre local et ce contrôle. Le verdict IA ne pilote pas l'envoi, qui n'attend jamais sa réponse et fonctionne sans clé IA.
- L'analyse transmet le titre boursier, le sens, le cours, l'heure, les variations et au plus trois titres d'actualité Finnhub des six dernières heures issus d'un scan Radar déjà enregistré depuis moins de dix minutes à la détection. Aucune recherche web facturée. Ni compte, ni seuil privé, ni identifiant utilisateur. Les données tierces et les commentaires du modèle restent à vérifier.
- Plafond applicatif de 5 000 tentatives par mois UTC. Au plus 4 000 octets par requête et 300 jetons en sortie, délai maximal de 8 s pour l'appel, sans reprise. À 0,10 $/million en entrée et 0,50 $/million en sortie, avec 5 000 jetons d'entrée estimés par tentative par prudence, le total estimé atteint 3,25 $ au plafond. Vérifier les [tarifs](https://developers.openai.com/api/docs/pricing/) avant activation. Ce plafond porte sur le nombre d'appels de ce module. Le tarif, les autres modules et les abonnements de données restent distincts.

## Mesure et contrôles

Une cassure publique crée dans la même transaction deux issues LIVE de source OPPORTUNITY sous la clé cassure_ouverture_30m. Les alertes privées restent hors du Laboratoire partagé. Le moteur commun mesure les rendements directionnels du sous-jacent à 15 minutes et 1 heure depuis la première ouverture 5 minutes disponible après détection, avec 10 points de base de coûts. La simulation ne mesure ni une entrée au tick, ni l'exécution après réception Telegram, ni le rendement d'une option.

La comparaison à 90 jours réutilise les rendements résolus à 1 h de la version courante. Elle conserve les avis négatifs, les délais et les échecs. Seuls les avis valides reçus strictement avant l'entrée participent à la comparaison IA. Les groupes sont imbriqués. Un avantage du filtre ne serait pas établi si sa moyenne nette était négative ou sans amélioration face à la référence comparable. Avant toute conclusion, contrôler la couverture, les jours distincts, l'incertitude par séance et la sensibilité aux coûts sur une période prospective intacte. Toute modification du détecteur, du filtre ou de la consigne incrémente VERSION.

## Notifications et délais

- Le message d'une cassure publique porte le titre, le sens, le niveau (plus haut ou plus bas de l'ouverture, public), le cours relevé au contrôle avec la mention FIGÉ et son heure à New York, et la mention « à l'essai ». Une alerte de prix personnelle garde ses propres canaux et part tout de suite ; son seuil ne sort jamais dans un message commun, et la fonction d'envoi commun refuse une fiche privée.
- Chaque envoi (cassure, abonné, canal) est réservé dans `opportunity_deliveries` avant la tentative. Une reprise ou un second passage ne renvoie donc jamais le même message. Les canaux et les abonnés partent en parallèle : un canal lent ou en panne ne retarde pas l'autre.
- Une nouvelle tentative n'a lieu que si le message n'est pas parti : une fois après un 429, à l'issue de l'attente demandée par le service (5 s au plus, sinon l'envoi est abandonné), et une fois quand le service n'a pas pu être joint. Un refus (webhook supprimé, chat inconnu) n'est pas retenté.
- L'issue reste inconnue, et le message n'est jamais renvoyé, dans trois cas : délai de 10 s dépassé, connexion coupée ou erreur 5xx du service ; processus interrompu entre la réservation et la réponse (la ligne reste en attente) ; redémarrage entre la détection et le contrôle à +1 min (le contrôle est en mémoire : rien n'est confirmé ni envoyé).
- Cinq instants sont distingués : transaction qui casse le niveau, détection par le serveur, confirmation à +1 min, tentative d'envoi, acceptation par le service. La page affiche pour mes envois, sur 90 jours et par canal, la médiane et le 95e centile de chaque étape avec les effectifs, et compte à part les envois non acceptés. L'acceptation par Telegram ou Discord ne prouve pas la réception sur un téléphone.

Tests sans appel externe depuis la racine :

```sh
node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/checks/check-opportunities.ts
node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/checks/check-opportunity-delivery.ts
node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-db.mjs
node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-notify-db.mjs
```

Les deux tests de base utilisent PostgreSQL local sur le port 5433, créent puis suppriment leur propre base éphémère, appliquent les migrations et simulent les services distants. La route admin inject-quote est volontairement exclue du détecteur pour ne pas générer d'appels payants.
