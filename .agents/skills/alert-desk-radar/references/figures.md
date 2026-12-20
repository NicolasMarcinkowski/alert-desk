# Figures et horizons du radar

Référence initiale a59690b. Les noms reprennent des figures classiques. Le logiciel en utilise des variantes déterministes. Les seuils méritent des tests indépendants.

## Fenêtres

La bougie source représente cinq minutes en séance régulière américaine. `clean` filtre les valeurs invalides, les périodes inachevées et les volumes nuls, puis garde la dernière occurrence par horodatage. L’agrégation part de 9 h 30 à New York et ignore les groupes incomplets. La séance ordinaire offre 78 bougies de 5 min, 26 de 15 min, 6 de 60 min ou une de 390 min. La dernière demi-heure ne forme pas une septième bougie horaire. Une séance écourtée ne produit pas de bougie quotidienne complète.

| Figure | Critère local | Durées possibles |
|---|---|---|
| Englobante | Corps précédent de sens contraire entièrement couvert par le corps courant | 5, 15, 60 min et jour |
| Marteau, étoile filante | Deux clôtures antérieures donnent le contexte. Corps entre 10 et 35 % de la fourchette, grande mèche au moins deux corps, petite mèche au plus un corps, couleur imposée | Les quatre |
| Étoile du matin | Trois bougies. Première baissière avec corps supérieur à 60 % de son amplitude. Petit corps entièrement au niveau ou sous la clôture précédente, puis reprise au-dessus du milieu du premier corps | Les quatre |
| Cassure 20 bougies | Clôture hors de l’extrême des vingt bougies précédentes, dans le sens du corps. Les séances peuvent se succéder | Les quatre avec historique suffisant |
| Franchissement VWAP | Changement de côté des clôtures successives par rapport au VWAP évolutif. Somme du prix typique (haut + bas + clôture) / 3 pondérée par les volumes depuis l’ouverture, sur l’unité choisie | 5, 15, 60 min |
| Cassure ouverture | Franchissement en clôture de la fourchette des 30 premières minutes complètes. Bougie démarrant entre 10 h et 11 h 30 exclue | 5 et 15 min |
| Sortie de compression | Amplitude totale des quatre précédentes inférieure à 1,4 fois la moyenne des amplitudes des vingt précédentes, puis clôture hors de cette zone | 5 et 15 min, jour si historique suffisant |
| Drapeau haussier | Impulsion supérieure à deux amplitudes moyennes, quatre bougies de consolidation au-dessus du milieu et sous le sommet, repli puis franchissement du sommet | Même contrainte que la compression |
| Double sommet | Deux pics sur deux blocs de sept, séparés par six bougies. Écart inférieur à 0,4 amplitude moyenne. Creux central profond de plus de deux amplitudes moyennes, puis rupture baissière | Même contrainte que la compression |

Pour les trois dernières figures, les vingt bougies précédentes doivent appartenir à la séance courante en intrajournalier. Première clôture possible à 11 h 15 en 5 min, 14 h 45 en 15 min. En 15 min, seule 14 h 45 est éligible avant 15 h. En 60 min, ces figures sont impossibles. En journalier, il faut au moins 21 séances complètes dans la fenêtre disponible. Le contexte de deux clôtures du marteau porte sur les bougies précédentes. Les dojis de corps nul sont écartés du bloc de figures continues.

## Mesure

La position normalisée de clôture vaut (clôture − bas) / (haut − bas). Sa transformation dans l’intervalle de −1 à +1 est nommée pressure. Une bougie plate donne zéro sur cette seconde échelle. Un ratio de 88 % indique où la bougie finit. Il ne chiffre pas la proportion de transactions acheteuses.

Pour les conditions exactes, relire `evaluate`. En particulier, les 20 observations d’une cassure correspondent à environ 100 minutes de cotation en 5 min et 5 heures en 15 min. Leurs horizons de simulation restent identiques. Une absence de figure sur un horizon non éligible ne dit rien sur la force du titre.
