# Avis en séance — protocole prospectif v3

Écrit le 27 décembre 2026 avant tout examen des rendements. Unité observée, la première cassure publique admissible d’un titre et d’une séance. Cette expérience reste exploratoire. Aucun résultat n’active une règle, une recommandation ou un ordre.

## Population gelée

- Vingt titres du Radar, cassure d’ouverture de 30 minutes, filtre local favorable à la détection. La confirmation à une minute sert uniquement aux notifications. L’exiger a posteriori changerait la population.
- Début au premier signal public favorable marqué en mode `compare`, y compris un refus de budget. Fin après 90 jours calendaires, premier jour de New York inclus. Ne pas repousser cette date en cas d’arrêt. Les périodes locales ou dégradées après démarrage restent dans le dénominateur. Avant ce démarrage, seuls les résultats descriptifs sont disponibles.
- Uniquement `OPPORTUNITY`, `LIVE`, `cassure_ouverture_30m`, version 3, exécution 1, horizon 1 h, coût aller-retour 10 points de base. Le moteur commun fixe l’entrée à la première ouverture 5 min admissible et fournit le rendement net directionnel du sous-jacent en %. Ni prime d’option ni exécution après notification. Exclure les alertes privées, le rejeu et les idées du matin. Leurs auteurs ne sélectionnent pas nécessairement les mêmes titres.
- Modèle `gpt-6-luna` et consigne v3. Un avis est utilisable seulement s’il est valide, reçu depuis la détection, en moins de 8 s et strictement avant l’entrée simulée. Comptabiliser séparément arrêts, quotas, erreurs, délais, données absentes et issues en attente. Un arrêt ne produit jamais une abstention synthétique.

## Comparaisons appariées

1. **Ajout de l’IA au filtre local.** Population de référence, toutes les cassures publiques favorables de la fenêtre. Parmi les cas appariables, comparer le rendement de la décision principale à celui du filtre seul, qui suit chacun des mêmes événements.
2. **Ajout des actualités.** Sous-population dont le relevé exploitable à la détection contient au moins un titre. Garder les paires où deux avis valides ont été reçus à temps, l’un avec au moins un titre transmis, l’autre sans. Même consigne et mêmes chiffres. Écart de la décision avec actualités moins la décision sans actualités. La variabilité du modèle peut expliquer des divergences.

Pour chaque bras, WATCH retient le rendement net. WAIT ou DISCARD donnent zéro. La moyenne des écarts en points de pourcentage par paire est le critère principal. Le taux de gains strictement positifs parmi les signaux retenus est secondaire. Publier effectifs, séances, désaccords, concentration maximale par titre et fraction appariable de toute la population concernée. Les raisons d’exclusion peuvent coexister. Une réponse manquante ou une cotation manquante ne vaut jamais zéro.

## Règle de lecture fixée avant observation

Par comparaison, exiger au moins 100 paires sur 30 séances de détection distinctes, 80 % de couverture et au plus 25 % des paires sur un seul titre. Ces seuils sont des garde-fous proposés pour ce pilote, sans garantie de puissance. Attendre la fin de la fenêtre et la résolution de toutes les issues en attente. D’ici là ou si un minimum manque, afficher « Non concluant ».

Intervalle approximatif par séance de New York. Pour N paires et G séances, sommer par séance les écarts centrés sur la moyenne générale. L’erreur type est la racine de la somme des carrés de ces sommes multipliée par G/(G−1), divisée par N. Utiliser ±2,242 erreurs types pour les deux comparaisons bilatérales (approximation normale, correction de Bonferroni). Une seule séance ne donne pas d’intervalle. Ce calcul ne traite pas la dépendance entre séances.

Un gain exploratoire exige une borne basse strictement positive et une moyenne nette de la politique testée strictement positive. Si la borne haute est au plus zéro ou si la moyenne testée est au plus zéro après les contrôles d’effectif, le critère échoue. Sinon, le résultat reste non concluant. Ne jamais retoucher les seuils sur cet échantillon. Une modification de la consigne, du modèle, du filtre ou du protocole nécessite une nouvelle version.

## Contrôle à la main

| Événement | Net à 1 h | Avis principal | Sans actualités | Écart IA − local | Écart avec − sans |
|---|---:|---|---|---:|---:|
| A | +1 % | WATCH | WAIT | 0 | +1 |
| B | −2 % | DISCARD | WATCH | +2 | +2 |
| C | +3 % | WAIT | WAIT | −3 | 0 |
| D | +4 % | WATCH à l’entrée | WAIT | exclu | exclu |
| E | inconnu | WATCH | WATCH | exclu | exclu |

Trois paires sur cinq, deux désaccords avec le témoin. Écart IA − local de −1/3 point, avec − sans de +1 point. Une décision retenue et gagnante avec actualités, une retenue et perdante sans actualités. Les deux comparaisons restent non concluantes.
