# Protocole · l'IA et les actualités apportent-elles quelque chose aux Opportunités ?

La v2 Codex remplace la v1 API du commit 4cce24f avant activation. Les fiches v3 restent exploratoires.

**Gelé le 27 décembre 2026, avant toute lecture de résultat.** Aucune observation des versions concernées n'existait alors : le pilote d'avis IA venait d'être écrit et restait désactivé. Ce document fixe d'avance les questions, l'échantillon, les mesures et les critères de décision. Le code qui l'applique est `src/lib/opportunities/protocol.ts` (fonctions pures, `PROTOCOL` figé) ; ses calculs sont vérifiés à la main dans `test/checks/check-opportunity-protocol.ts`.

Le protocole ne change pas après lecture des données. Toute retouche (questions, seuils, versions, échantillon) crée un **nouveau protocole**, avec une nouvelle clé, jugé depuis zéro sur un nouvel échantillon prospectif. Un résultat, quel qu'il soit, ne modifie jamais automatiquement un score, une règle ou un statut de recommandation (invariant 9) : il s'affiche, c'est tout.

## Deux questions distinctes

**Q1 — L'avis IA apporte-t-il quelque chose au filtre local ?** Sur les mêmes cassures publiques admissibles, comparer « suivre toutes les cassures retenues par le filtre local » et « ne suivre que celles que l'IA classe à surveiller ».

**Q2 — À modèle et consigne identiques, ajouter les actualités change-t-il les décisions et leur résultat ?** Sur les mêmes cassures, comparer l'avis rendu avec les actualités figées et l'avis témoin rendu sans elles (mode `experience`).

Les deux questions ne se mélangent pas : Q1 juge l'avis tel qu'il est déployé, Q2 isole le seul effet des actualités.

## Versions gelées

| Élément | Valeur |
|---|---|
| Clé du protocole | `opportunites-codex-v2` |
| Détecteur, filtre et consigne (`VERSION` de `detector.ts`) | 4 |
| Modèle de mesure (`EXECUTION_VERSION`) | 1 |
| Modèle d'IA | `gpt-5.4-mini` sur abonnement Codex, `effort: low`, sortie structurée |
| Source, origine, horizon | `OPPORTUNITY`, `LIVE`, `1h` |
| Coûts de transaction | 10 points de base aller-retour (ceux du moteur commun) |

Un contrôle numérique échoue si `VERSION` change sans nouveau protocole.

## Échantillon

- **Prospectif.** Il commence au premier jour de bourse où le mode `experience` (ou `avis` pour Q1 seule) est actif, date inscrite dans `PROTOCOL.startDay` par un commit fait ce jour-là, avant toute lecture. Tant que cette date est vide, le protocole est **non commencé**. Les événements antérieurs, ou d'une autre version, sont **exploratoires** : affichés à part, jamais utilisés pour conclure.
- **Inclusion.** Cassure publique (aucune fiche privée : les alertes personnelles sont exclues de toute vue commune), filtre local favorable, versions ci-dessus, issue LIVE à une heure. Aucun rejeu (BACKFILL), aucune prime d'option : on mesure le **sous-jacent**.
- **Hors protocole.** Les idées du matin de Claude et de Codex : chaque auteur choisit ses titres, ses niveaux et ses jours, donc leurs résultats bruts ne se comparent pas entre eux (une différence de sélection, pas de jugement). Elles restent mesurées séparément dans le Laboratoire (`idee_ia_claude`, `idee_ia_codex`), sans classement de l'un contre l'autre.

## Mesures

**Mesure principale : rendement net directionnel moyen du sous-jacent à une heure, par événement admissible**, tel que le calcule `src/lib/outcomes/measure.ts` (entrée à la première ouverture 5 minutes après la détection, coûts déduits).

- **Q1.** Pour chaque événement valide, le filtre local « rapporte » r ; la sélection par l'IA rapporte r si l'avis est « à surveiller », **0** sinon (abstention). L'écart par événement vaut (IA − filtre) ; sa moyenne est l'apport de l'IA.
- **Q2.** Pour chaque paire valide, l'écart vaut (avec actualités − sans actualités), chaque côté valant r s'il retient le signal et 0 s'il s'abstient.
- **Valide** signifie : issue résolue, avis conforme reçu **strictement avant l'entrée** (et, pour Q2, avis témoin conforme lui aussi reçu avant l'entrée).
- **Jamais comptés comme une perte ou une abstention**, et rapportés à part : panne du fournisseur, délai dépassé (et réponses tardives), plafond atteint, avis reçu après l'entrée, avis non demandé, donnée de prix absente (issue non résolue). Leur part donne la **couverture** : événements valides / événements inclus dont l'issue est connue.
- **Rapportés aussi :** nombre de séances distinctes, concentration par titre (part du titre le plus fréquent), désaccords entre les deux avis (Q2), nombre d’appels Codex (quota partagé), taux de réussite parmi les décisions retenues **avec son dénominateur** — jamais présenté comme la mesure principale.
- **Incertitude par séance.** Intervalle de confiance à 95 % de l'écart moyen, avec un écart-type robuste regroupé par séance de New York (correction G/(G−1), loi de Student à G−1 degrés de liberté) : des cassures du même jour ne sont pas des observations indépendantes.

## Décision, fixée d'avance

Trois issues, rien d'autre :

1. **On ne sait pas encore** — tant qu'une condition manque : au moins **40 séances** distinctes, au moins **60 événements valides** (Q1) ou **40 paires valides** (Q2), couverture d'au moins **80 %**, aucun titre au-delà de **40 %** des événements. Ou si l'intervalle contient à la fois 0 et le seuil d'intérêt.
2. **Apport** — conditions remplies et borne basse de l'intervalle **> 0**.
3. **Pas d'apport utile** (critère d'échec) — conditions remplies et borne haute **< 0,05 %** : même dans le meilleur cas, l'avis n'améliore pas le rendement d'au moins 5 points de base par événement, la moitié du coût de transaction supposé.

Justification des seuils : une cassure au plus par titre et par séance, une partie seulement passe le filtre ; 40 séances donnent un écart-type par séance assez stable, 60 événements évitent qu'une poignée de cas décide ; en dessous de 80 % de couverture, les avis manquants peuvent ne pas manquer au hasard (panne un jour agité, par exemple).

Ces verdicts sont descriptifs. Même « Apport » ne valide aucune règle et ne fait d'aucun signal une recommandation : il faudrait un nouveau protocole de validation, prospectif, sur une période intacte.
