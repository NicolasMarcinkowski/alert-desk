---
name: alert-desk-amelioration
description: Maintenir les connaissances d’Alert Desk après un développement, faire une rétrospective, tester une hypothèse de marché ou comparer les performances de versions du scanner sans surajustement.
---

# Améliorer Alert Desk à partir des écarts constatés

Consulter [le guide commun](../../../CLAUDE.md) pour les invariants et le périmètre des moteurs.

## À chaque développement

1. Depuis la racine, lancer `node scripts/check-alert-desk-skills.mjs` pour les changements locaux ou ajouter `--base <sha>` pour comparer une révision à HEAD. Distinguer modifications du jour et travaux préexistants. Le rapport indique les documents potentiellement touchés.
2. Examiner le diff fonctionnel et ses tests. Si un comportement décrit change, modifier la source documentaire du domaine et son exemple dans le même lot. Vérifier les liens et commandes. Si une description reste exacte, laisser le fichier intact. Pour un nouveau domaine, étendre la carte du script.
3. Transformer un incident reproduit en test de non-régression. Documenter le symptôme, la cause établie, le changement et la preuve du résultat. Exclure secrets et données personnelles. Garder les particularités d’une version dans l’historique.
4. Relancer le contrôle et les tests pertinents. Le signal automatique est un rappel de revue. Un fichier modifié ne constitue pas une preuve d’exactitude. Résumer les lacunes restantes dans le bilan. L’autorisation de livrer est distincte de celle d’éditer une skill.

## Pour améliorer les signaux

Partir d’une hypothèse falsifiable avec une référence simple et un critère d’échec fixé avant l’expérience. Documenter univers, période, fenêtre, règles, fournisseur, instant de disponibilité des données, coûts, version du moteur et changements testés. Ne faire varier qu’une hypothèse par comparaison.

- Priorité 1. Comparer les cassures des 30 premières minutes avec et sans filtre de volume au même créneau en 5 et 15 min. Contrôler gaps, volatilité et relation au marché.
- Priorité 2. Tester les reprises de VWAP avec et sans confirmation par SPY/QQQ. Comparer à un modèle simple de suivi de tendance sur les mêmes horaires.
- Priorité 3. Comparer les sorties de compression avec et sans nouvelle vérifiée. Employer la première disponibilité réelle de la nouvelle. Une étude de maintien pendant la nuit ou le week-end a besoin de son propre protocole avec gaps et risque de clôture.
- Conserver les chandeliers isolés et un scénario sans filtre comme références. Les hypothèses proposées restent à évaluer.

Le comparatif du radar (calculé dans les relevés, plus affiché sur la page Radar depuis le 25 décembre 2026 : les résultats se lisent dans /labo) utilise une entrée à l’ouverture suivante et douze bougies de cinq minutes, coût aller-retour simulé de 0,10 %. Le journal observé prend la première ouverture après la détection. Distinguer signaux de chaque figure, signaux uniques et alertes effectivement reçues. Les figures peuvent se chevaucher et le classement trié sur moins de trente observations demeure fragile. La simulation ne mesure pas l’exécution d’une option ni la valeur ajoutée des résumés IA.

Séparer chronologiquement apprentissage, validation glissante et période finale intacte. Espacer les découpages d’au moins l’horizon mesuré. Regrouper les observations corrélées par séance, tenir compte des tests multiples, des titres retirés et du biais de sélection. Mesurer effectifs, moyenne et médiane nettes, dispersion, intervalle d’incertitude, pire perte, baisse maximale sur une trajectoire de capital définie, nombre de signaux et faux positifs. Comparer plusieurs hypothèses de frais et de décalage. Si l’échantillon ne permet pas de trancher, l’indiquer.

Avant toute modification des seuils, conserver l’ancienne règle, définir un identifiant de version pour les observations futures et prévoir une période parallèle de simulation. Le radar enregistre strategyVersion dans les instantanés et les signaux. Isoler les observations antérieures sans version. Ne pas fusionner plusieurs régimes sans traçabilité. Les résultats déclenchent une revue humaine. Aucune réécriture automatique des seuils ni passage d’ordre.

Dans /labo, étudier séparément Observé (LIVE par défaut) et Rejoué (BACKFILL). Comparer versions, nombre de séances de détection NY, heure locale et effectifs disponibles. L’excès brut retranche le rendement SPY multiplié par la direction. Les excursions et la référence absentes restent exclues de leurs moyennes respectives. Rejouer deux fois le même historique doit préserver les identités et les mesures déjà résolues.

Pour les douze chandeliers journaliers, lire src/lib/rules/candles.ts et lancer node --experimental-strip-types test/check-candles.mjs. Les six clôtures avant la figure définissent la tendance préalable. Conserver les clés et les seuils figés. Distinguer avantage par rapport aux entrées comparables, espérance nette en R et rendements à horizon fixe. Les deux dernières années servent au test final.

Opportunités à l’essai (docs/opportunites.md) : garder les cassures publiques distinctes du Radar. Les issues OPPORTUNITY suivent le moteur commun en LIVE sur 15m et 1h. Comparer les classements IA favorables aux avis reçus avant entrée sur la même population filtrée. Conserver les refus et les absences de données. Les alertes privées ne rejoignent jamais le laboratoire. Les actualités d’une fiche sont celles du relevé Radar fait avant la détection, figées à ce moment (`src/lib/opportunities/news.ts`) : ne jamais les recalculer ni y ajouter un titre vu après coup, même antidaté par le fournisseur ; l’avis IA reste en suivi local sans `OPPORTUNITIES_AI_MODE` explicite, et l’expérience avec et sans actualités exige `OPPORTUNITIES_AI_MODE=experience`. Un avis arrivé après le délai n’est jamais retenu : ne pas le compter dans une comparaison. L’apport de l’avis IA et des actualités se juge uniquement selon `docs/protocole-ia-opportunites.md` (gelé avant toute donnée) : ne pas changer ses seuils au vu des résultats, ne pas comparer brutement les idées de Claude et de Codex, ne jamais déduire d’un verdict une modification de règle ou une recommandation. Incrémenter VERSION si le déclencheur, le filtre ou la consigne change.
