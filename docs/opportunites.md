# Opportunités en séance · protocole v3

## Mise en route

1. Appliquer les migrations de la branche avec `prisma migrate deploy`, y compris `20261227140000_opportunity_pilot`, puis régénérer le client avec `yarn prisma:generate`. Redémarrer le serveur de développement après génération. L’ajout de la préférence privée et du compteur quotidien conserve les préférences et compteurs existants. Aucun nouveau cron.
2. Renseigner `FINNHUB_API_KEY` côté serveur. Les 20 titres du Radar utilisent les places libres de la connexion existante, derrière les abonnements personnels. Le détecteur démarre par défaut en production. `OPPORTUNITIES_ENABLED=1` l'active en développement, `0` le coupe. Conserver le Radar pour l'historique 5 minutes, les actualités et la résolution en séance.
3. Conserver `OPPORTUNITIES_AI_MODE=local` et une clé vide pour la mise en service. Les fiches montrent les actualités même sans IA. Vérifier la mention « Suivi local » et les préférences sur la page.
4. Dans **Recherche → Opportunités → Titres, alertes personnelles et notifications**, activer les options souhaitées. Créer des fiches privées, y autoriser un avis externe, recevoir des cassures sur Telegram ou sur Discord sont quatre choix désactivés à l’origine. Le second exige le premier. Configurer les canaux dans Réglages › Notifications. Une case cochée sans canal s’enregistre et rien ne part. La catégorie Discord « Opportunités » utilise le salon par défaut ou le salon dédié choisi. La désactiver rend ces envois silencieux. Une alerte privée suit la catégorie « Alertes personnelles et plans ». Aucun repli entre salons. L'abonnement au Radar n'inscrit personne aux Opportunités.
5. Pour surveiller un seuil privé, créer dans Alertes une règle de prix à la hausse ou à la baisse sur un des 20 titres. On peut par exemple surveiller un seuil fictif de 145 $ sur NVDA. La notification habituelle conserve les canaux et le réarmement de la règle. Seul un déclenchement sur une transaction Finnhub admissible en séance crée en parallèle une fiche privée. Une alerte déjà déclenchée par le chargement REST, par une cotation différée ou hors séance ne crée donc pas de fiche. Les règles gérées automatiquement sont exclues.

## Observation

- La v3 étudie l’apport d’un avis et celui des actualités sur les mêmes cassures publiques favorables. Aucun verdict de recommandation et aucun passage d'ordre.
- Le serveur conserve en mémoire les transactions Finnhub reçues dans l'ordre et âgées au plus de 5 secondes. Il observe la plage de 9 h 30 à 10 h à New York. Il faut au moins une transaction par minute, une plage non plate et au plus 5 secondes depuis la transaction précédant la première sortie stricte. Après interruption, les minutes absentes restent absentes. Une sortie sur trou de flux est écartée pour la séance. Une seule cassure par titre et jour, avant 14 h 55 NY ou 11 h 55 les demi-séances connues. Actualiser le [calendrier NYSE](https://www.nyse.com/markets/hours-calendars) pour les années suivant 2029. Les fermetures exceptionnelles ne sont pas détectées.
- Le filtre local exige une variation directionnelle supérieure à l'amplitude médiane des 20 fenêtres glissantes de 5 minutes précédentes, et supérieure dans ce sens à la variation du SPY (QQQ pour SPY). La dernière minute en cours est exclue. Les valeurs sont calculées sur les dernières transactions observées dans les minutes concernées. L'absence de référence laisse le filtre indéterminé.
- Le serveur diffuse un avis de changement via la connexion SSE partagée après enregistrement. L'écran se rafraîchit aussi toutes les 30 secondes lorsqu'il est visible. Le délai affiché va de l'horodatage de la transaction à sa détection serveur, et ne mesure aucune livraison au téléphone.
- Contrôle après 60 secondes avec 10 secondes de tolérance. Le prix doit encore être strictement au-delà du niveau, avec une nouvelle transaction fraîche. Un retour intermédiaire est possible. Le contrôle est en mémoire, une interruption laisse un état inconnu. Telegram et Discord ne reçoivent que les cassures publiques qui passent le filtre local et ce contrôle. Le verdict IA ne pilote pas l'envoi, qui n'attend jamais sa réponse et fonctionne sans clé IA.

## Actualités à la détection

Le Radar date la réception de la réponse Finnhub indépendamment de la récupération des cours. Les deux derniers relevés restent en mémoire par symbole. Au démarrage, le dernier scan en base peut servir de repli. La fiche conserve le relevé connu à la détection dans `opportunities.analysis`, même si le modèle est éteint ou en panne. Une publication antidatée reçue ensuite reste exclue. Si aucun relevé antérieur n’est récupérable, la fiche indique une source indisponible.

Un relevé de plus de dix minutes est trop ancien. Un relevé exploitable peut être vide. Au plus trois publications des six dernières heures sont conservées avec l’heure de publication et de relevé, le titre et, si disponibles, la source, le lien HTTPS et l’extrait fourni. Le lecteur ne télécharge aucun article. Les liens ne sont pas transmis au modèle. Les extraits non fiables sont limités et rendus comme texte. Une coïncidence temporelle ne démontre aucune cause.

## Avis à l’essai

Le flux Finnhub passe par le détecteur public ou par le tir atomique d’une alerte manuelle. L’alerte privée garde sa notification immédiate et son propre canal. Un identifiant par événement empêche un doublon de déclencher un second traitement. L’écriture de la fiche et la programmation du contrôle à une minute précèdent tout appel. Les avis complètent le site par SSE, sans message Discord ou Telegram supplémentaire.

| Mode serveur | Traitement |
|---|---|
| `local` | Détection, relevé, notifications et simulation. Zéro appel de modèle pour ce module. |
| `review` | Un avis pour une cassure publique favorable ou une fiche privée avec consentement distinct. |
| `compare` | Même avis, plus un témoin sans actualités uniquement pour les cassures publiques avec titres transmis. |

Pour appeler un modèle, il faut un mode explicite, une clé dédiée `OPPORTUNITIES_OPENAI_KEY` et deux plafonds positifs. Une faute de frappe, un plafond absent, nul ou invalide laisse le suivi local. Aucune reprise de la clé ou du budget du Radar. L’ancien drapeau `OPPORTUNITIES_NEWS_COMPARISON` est sans effet. Le lanceur sur abonnement des idées du matin vérifie les tâches toutes les cinq minutes, ce qui ne permet pas de tenir le délai de huit secondes. Ce pilote ne le sollicite jamais.

Les valeurs proposées dans `.env.example` sont `OPPORTUNITIES_AI_DAILY_LIMIT=12` et `OPPORTUNITIES_AI_MONTHLY_LIMIT=240`. Cela permet jusqu’à six paires par jour sur vingt séances si aucun autre avis ne consomme le budget. Les plafonds sont partagés entre les utilisateurs de ce module. Ils s’appliquent en UTC, par jour et par mois, de 1 à 5 000 tentatives chacun. Réservation atomique avant envoi, deux places ensemble pour une paire, aucune nouvelle tentative. Les réservations restent consommées en cas de panne ou d’interruption. Le quota peut exclure les signaux tardifs de façon systématique. L’écran affiche la couverture.

Le modèle repris du prototype est `gpt-6-luna`. Vérifier sa disponibilité, ses paramètres et le tarif du compte API avant tout essai réel. Ces limites plafonnent les tentatives, sans garantir un montant en euros. Requête limitée à 4 000 octets, sortie à 300 jetons. Le modèle reçoit le symbole, l’heure, le cours, le sens, les variations, la référence et les actualités retenues. Aucun seuil personnel, compte, portefeuille ou identifiant d’utilisateur. La carte distingue avis, risque contraire, données manquantes et état du témoin. Après huit secondes depuis la détection, la réponse est inutilisable.

**Retour arrière.** Repasser en `local`, retirer la clé dédiée et recréer le service avec cette configuration. Retirer aussi la clé avant tout retour à une ancienne image qui pouvait l’utiliser seule. Les nouvelles colonnes et la table peuvent rester en place. Vérifier le retour au suivi local et les notifications indépendantes. La période de mesure continue de courir.

## Mesure et contrôles

Une cassure publique crée dans la même transaction deux issues LIVE de source OPPORTUNITY sous la clé cassure_ouverture_30m. Les alertes privées restent hors du Laboratoire partagé. Le moteur commun mesure les rendements directionnels du sous-jacent à 15 minutes et 1 heure depuis la première ouverture 5 minutes disponible après détection, avec 10 points de base de coûts. La simulation ne mesure ni une entrée au tick, ni l'exécution après réception Telegram, ni le rendement d'une option.

Le tableau descriptif des 90 derniers jours porte sur les issues résolues à 1 h de la version courante. L’[étude prospective v3](opportunites-protocole-v3.md) a une fenêtre fixe distincte. Son point de départ est la première cassure admissible en mode comparaison. Les fiches historiques restent lisibles avec leur version. Ne jamais recalculer une issue ancienne. Une modification du déclencheur, du filtre, du modèle, de la consigne ou du protocole impose une nouvelle version.

## Notifications et délais

- Le message d'une cassure publique porte le titre, le sens, le niveau (plus haut ou plus bas de l'ouverture, public), le cours relevé au contrôle avec la mention FIGÉ et son heure à New York, et la mention « à l'essai ». Une alerte de prix personnelle garde ses propres canaux et part tout de suite ; son seuil ne sort jamais dans un message commun, et la fonction d'envoi commun refuse une fiche privée.
- Chaque envoi (cassure, abonné, canal) est réservé dans `opportunity_deliveries` avant la tentative. Une reprise ou un second passage ne renvoie donc jamais le même message. Les canaux et les abonnés partent en parallèle : un canal lent ou en panne ne retarde pas l'autre.
- Une nouvelle tentative n'a lieu que si le message n'est pas parti : une fois après un 429, à l'issue de l'attente demandée par le service (5 s au plus, sinon l'envoi est abandonné), et une fois quand le service n'a pas pu être joint. Un refus (webhook supprimé, chat inconnu) n'est pas retenté.
- L'issue reste inconnue, et le message n'est jamais renvoyé, dans trois cas : délai de 10 s dépassé, connexion coupée ou erreur 5xx du service ; processus interrompu entre la réservation et la réponse (la ligne reste en attente) ; redémarrage entre la détection et le contrôle à +1 min (le contrôle est en mémoire : rien n'est confirmé ni envoyé).
- Cinq instants sont distingués : transaction qui casse le niveau, détection par le serveur, confirmation à +1 min, tentative d'envoi, acceptation par le service. La page affiche pour mes envois, sur 90 jours et par canal, la médiane et le 95e centile de chaque étape avec les effectifs, et compte à part les envois non acceptés. L'acceptation par Telegram ou Discord ne prouve pas la réception sur un téléphone.

Depuis la racine, lancer ces tests sans appel externe.

```sh
node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/checks/check-opportunities.ts
node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/checks/check-opportunity-delivery.ts
node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-db.mjs
node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-notify-db.mjs
```

Les deux tests de base utilisent PostgreSQL local sur le port 5433, créent puis suppriment leur propre base éphémère, appliquent les migrations et simulent les services distants. La route admin inject-quote est volontairement exclue du détecteur pour ne pas générer d'appels payants.
