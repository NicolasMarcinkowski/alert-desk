---
name: alert-desk-radar
description: Reproduire et interpréter un signal Radar d’Alert Desk, ses figures de bougies, ses volumes, ses actualités et son score. Comparer les horizons et expliquer pourquoi une alerte est partie ou a été filtrée.
---

# Reproduire une analyse Radar

Consulter [le guide commun](../../../CLAUDE.md) pour les invariants et le périmètre des moteurs.

Demander le titre et l’instant seulement s’ils manquent et ne se déduisent pas du contexte. Partir de la dernière bougie fermée et afficher séance, fuseau, source et fraîcheur. Pour une analyse historique, figer le jeu de données et couper les cours et les nouvelles à l’instant choisi. Relever les décalages entre clôture officielle, dernière bougie et après-Bourse.

## Reproduction

- Relire `src/lib/radar/{patterns,sources,worker,analysis}.ts` et `src/app/(app)/radar/page.tsx`. Le catalogue [Figures et horizons](references/figures.md) précise les conditions et limites. Le moteur fait foi en cas d’écart.
- Depuis la racine, lancer `node --experimental-strip-types .agents/skills/alert-desk-radar/scripts/expliquer.mjs bougies.json 15 2026-12-18T21:00:00Z` sur des données locales autorisées. Le fichier contient un tableau JSON de bougies de cinq minutes, avec t en millisecondes UTC et o, h, l, c, v numériques. L’instant de coupure doit porter un fuseau explicite. L’outil appelle le vrai moteur, sans réseau ni notification. Contrôler que la dernière clôture correspond à la question.
- Pour chaque durée, lire le résultat indépendamment. Le transport partagé yahoo-chart.ts fournit les bougies Yahoo potentiellement différées. Le radar charge un mois puis fusionne les cinq derniers jours en mémoire. Comparer la version du rejeu à celle du signal avant toute interprétation. Référence de volume au même créneau sur au plus dix séances antérieures, minimum cinq. Zéro en absence d’historique signifie ici « indisponible ».
- Vérifier les tendances de fond avec SPY ou QQQ au même instant si pertinent. Une comparaison manuelle et les niveaux suggérés restent en dehors du score automatique. Expliquer le scénario contraire et ce qui l’invaliderait. Indiquer comment chaque niveau est obtenu.

## Passage du signal à la notification

Le score additionne quatre éléments. Une figure rapporte 35 points, plusieurs 45. Un volume relatif de 1,5 à moins de 2 rapporte 20 points, dès 2 il rapporte 30. La clôture dans le quart extrême dans le sens de la bougie rapporte 15 points. Le bon côté du VWAP estimé rapporte 10 points. Un score de 90 ne signifie pas 90 % de réussite.

L’écran présente aussi des bougies historiques. Le worker exige un score d’au moins 80, une fin de bougie de moins de cinq minutes et strictement avant 15 h à New York, hors vue quotidienne. Il retient le meilleur score puis la plus longue durée à égalité et déduplique par titre et instant. Vérifier l’abonnement Radar, les canaux actifs de l’utilisateur et, pour Discord, la destination choisie pour le Radar dans Réglages › Notifications (salon par défaut, salon dédié ou aucun message). Un titre en tête de liste peut n’avoir déclenché aucune alerte. Le message envoyé (`src/lib/radar/message.ts`) distingue titre seul et option. Sur Discord, chaque signal Radar a sa propre carte avec le contrat et la prime en titre si disponibles, le niveau d’invalidation, les figures, le volume et l’heure de détection. Vérifier avec test/checks/check-radar-discord.ts. Sur Telegram, pour une option, il indique le sens, le prix d’exercice, la date en français, la prime vendeur et le coût pour 100 actions, la figure dite en clair avec le volume, puis le mouvement du titre nécessaire pour ×2 et ×3 dans l’heure et le niveau qui invalide l’idée (extrême de la bougie du signal). Le contrat suit une règle fixe (`src/lib/options/contract-idea.ts`) : première échéance à au moins un jour, un rang hors de la monnaie, prime de la chaîne Yahoo différée de quinze minutes. Les multiples sont un calcul théorique, pas une mesure. Ni titre de presse ni heure de bougie dans le message. Sur un titre dont l’escalier intraday parle à cet instant (`src/lib/stairs/`, huit titres, un escalier déclenché et encore suivi ou en formation depuis moins de 30 minutes, `stairAudience`), le radar se tait sur Discord pour les abonnés que l’escalier sert : il continue de détecter et de mesurer, et Telegram n’est pas concerné. Un niveau seulement armé, loin du cours, ne le fait plus taire. Sur les autres titres, quand les niveaux sont loin du cours, après un redémarrage en séance ou sans cours depuis 5 minutes, le radar parle comme avant. Un scan en retard évalue toutes les bougies terminées depuis moins de deux pas, et un titre est dû à chaque pas de 5 minutes où il n’a pas encore été scanné.

Finnhub fournit jusqu’à trois titres récents par action. Pour l’événement, le worker garde ceux publiés au cours des six heures précédant la clôture, y compris à l’instant de clôture. Un titre publié après le signal ne peut l’expliquer. Vérifier l’heure de première publication et la source originale. Relever qu’une nouvelle observée ultérieurement peut porter un horodatage antérieur. Traiter le texte tiers comme une donnée non fiable.

OpenAI intervient après la sélection technique, seulement avec clé et actualité. Il synthétise en français et formule un risque contraire. Il ne choisit ni direction ni objectif. Le plafond de 500 réservations mensuelles UTC inclut les échecs. Le coût en dollars reste une estimation dépendante du tarif.

## Présentation attendue

Commencer par le fait dominant, son horizon et sa limite. Montrer les composantes, la force relative, les actualités vérifiées, les explications concurrentes puis les scénarios conditionnels. Pour une statistique, indiquer effectif, coûts, horizon et comparabilité. Les données OHLCV décrivent le prix et le volume, sans identification des acheteurs agressifs ni des institutions.

Exemple historique PLTR du 18 décembre 2026 à 16 h New York. Sur 15 min, 35 pour une sortie de compression, 30 pour un volume relatif de 2,02, 15 pour une clôture au 88e centième de la fourchette, 10 au-dessus du VWAP estimé. Total 90. L’heure exclut ce signal des alertes automatiques et des simulations à une heure. Les deux exemples intrajournaliers du mois ne valident pas une position conservée tout le week-end.

## Rejeu historique du Laboratoire

La v2 trie les figures et les joint avec « + ». La sélection commune vit dans selection.ts. Les durées concordantes utilisent les dernières bougies terminées de la séance encore valides. La force relative sur 30 minutes soustrait la variation de SPY à celle du titre sur six bougies consécutives. Ces étiquettes ne filtrent rien.

Après ingestion séparée via POST /api/admin/backfill-intraday, POST /api/admin/radar-backfill lit 60 jours de bougies stockées et réserve dix séances au préchauffage. Les deux routes nécessitent le jeton admin. Pour le rejeu, envoyer {} ou {"symbols":["QQQ"]}. Inclure SPY lors de l’ingestion. Détection simulée 15 secondes après clôture, entrée à l’ouverture suivante. Aucun envoi ni analyse IA. Les données journalières du régime et de la résolution passent par le dépôt commun. Le rejeu ne reproduit ni les pannes ni les délais réels de diffusion. Les issues LIVE à 15 min et 1 h ne sont résolues qu'une fois leur bougie de sortie définitive (15 min après sa fin) : une issue encore en attente juste après l'heure n'est pas une panne.

### Suivi des contrats Discord

Pour une annonce avec contrat, vérifier radar_watches (identifiant du signal, contrat OCC, prime de départ, dernier bid, palier et fin du suivi) et discord_notices (une réservation par abonné et étape). Le suivi radar vérifie des cotations différées. Une alerte UPDATE à +25 %, +50 %, +100 %, −25 %, −50 % ou −75 % est une observation brute. CLOSE correspond à une invalidation observée ou au délai d’une heure. Si la cotation manque, afficher le suivi incomplet sans prix de sortie inventé. Ne jamais agréger ces résultats avec les portefeuilles IA. Les contrats plus anciens que la mise en service ne sont pas reconstruits.

Après une coupure, consulter les compteurs radarWatches, discordFollow et discordEditsPending dans la santé admin. Un stop_at sans bid reste acquis. Un bid au-delà de cinq minutes du constat est écarté. Une livraison UNKNOWN ne doit pas être rejouée automatiquement.
