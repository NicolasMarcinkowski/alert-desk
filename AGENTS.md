# Alert Desk

Le dépôt contient cinq compétences Codex en français sous `.agents/skills/`. Lire la compétence pertinente pour une tâche qui concerne son domaine. Les chemins de code sont relatifs à la racine du dépôt.

| Compétence | Quand l’utiliser |
|---|---|
| [$alert-desk-plateforme](.agents/skills/alert-desk-plateforme/SKILL.md) | Architecture, écrans, import Flex, prix et incidents fonctionnels |
| [$alert-desk-radar](.agents/skills/alert-desk-radar/SKILL.md) | Figures, durée des bougies, score, éligibilité et explications IA |
| [$alert-desk-options](.agents/skills/alert-desk-options/SKILL.md) | Chaînes, scénarios, échéances et risques |
| [$alert-desk-deploiement](.agents/skills/alert-desk-deploiement/SKILL.md) | GitHub Actions, NAS, migrations, vérification de production |
| [$alert-desk-amelioration](.agents/skills/alert-desk-amelioration/SKILL.md) | Évaluation des stratégies et maintenance des connaissances |

## Fin d’une évolution fonctionnelle

Exécuter `node scripts/check-alert-desk-skills.mjs` et relire les sujets concernés par la tâche. Corriger les consignes ou exemples devenus faux dans le même lot que le changement. Ajouter un test de non-régression lorsqu’un incident a été reproduit. Séparer les travaux locaux préexistants, les fichiers de la tâche et les changements réellement déployés. Ne conserver ni secrets ni données de comptes individuels dans ces documents.

Le contrôle s’exécute aussi sur les pull requests et les pushs sur main lorsque le workflow de revue est installé sur GitHub. Il indique quoi relire. Il ne modifie aucun fichier, paramètre de trading ou environnement distant. Une revue ne vaut pas autorisation de publier.

## Rejouer un signal

Voir la [méthode de calcul et les unités de temps](.agents/skills/alert-desk-radar/references/figures.md). Depuis la racine, avec Node 22.18 ou plus récent, lancer `node --experimental-strip-types test/check-radar.mjs` pour les tests du moteur et `node test/check-skill-radar.mjs` pour le lecteur de données historiques. Les deux tests sont hors ligne.
