# Spécialistes par titre — pilote à l'essai

État au 1er janvier 2027. Code : `src/lib/specialists/`. Écran privé : `/specialistes`. Cadrage d'origine : le plan rédigé par Codex (`docs/plan-agents-par-titre-claude.md`, resté hors du dépôt dans le dossier principal).

## En une phrase

Quand le Radar retient un signal sur un titre, Claude et Codex reçoivent chacun le même dossier du titre, figé à l'instant de la détection, et répondent à une seule question : **suivre ou passer ce signal pendant une heure**. Le premier avis valide s'affiche dès qu'il arrive ; l'autre auteur et les autres titres continuent sans l'attendre.

Le pilote tourne à côté de l'existant. Il ne notifie personne, ne passe aucun ordre, ne touche ni aux portefeuilles simulés, ni au laboratoire, ni au Radar — il lit seulement ce que le Radar a déjà écrit. Il est **coupé par défaut**, en production comme ailleurs.

## Ce qui est livré

| Lot du plan | Livré | Reste |
|---|---|---|
| 0 · Point de départ et interrupteurs | Interrupteur maître, quatre modes, un interrupteur par auteur, écran réservé. Mesure du retard de détection, des volumes et des chevauchements du Radar, et des trois temps du pilote (prise en charge, attente, appel). | La fin du résumé et le départ de la notification ne sont pas tracés par signal par le Radar : rendus « inconnus ». Les chiffres réels du NAS ne sont pas relevés. |
| 1 · Mémoire par action | Titres de presse relevés par le Radar, gardés 30 jours avec l'heure où ils ont été vus, révisions quand un article change ; prochaine date de résultats relevée une fois par jour ; journal des relevés (source lue ou muette). Dossier figé, avec son empreinte. | Ce n'est pas toute la presse : trois titres au plus par relevé du Radar. La photo d'options n'entre que si le relevé de nuit existe pour le titre. |
| 2 · Titres et auteurs indépendants | Une file par auteur, réservation d'une tâche avec tentative, bail et budget dans une même transaction, réponse acceptée pour la seule tentative en cours, aucune relance. Faux modèle interne pour la simulation. Mode `specialists` du lanceur sur abonnement, une boucle par auteur. | Le lanceur n'a pas de service Docker pour ce mode : il n'est lancé nulle part. |
| 3 · Consommation et délais | Plafonds figés (voir plus bas), suspension d'un auteur après un refus du service, décompte des appels réservés, revenus, en échec, perdus, et de la consommation inconnue. | Ces plafonds sont ceux de l'app : ils ne disent rien du solde réel d'un abonnement partagé. |
| 4 · Mesure | Bilan apparié contre l'issue Radar en direct à 1 h du même signal, intervalle à 95 % par rééchantillonnage des séances, second bilan « avis manquant = on suit le Radar », comparaison des auteurs sur leurs signaux communs, verdict fermé tant que les effectifs manquent. | Aucune donnée réelle : le bilan n'a tourné que sur des séances fabriquées. L'étude « avec et sans actualités » du plan n'est pas faite. |

**Aucun modèle n'a été appelé** pour cette livraison, et rien n'a été poussé ni déployé.

## Interrupteurs

| Variable | Effet |
|---|---|
| `SPECIALISTS_ENABLED=1` | Interrupteur maître. Absent ou différent de `1` : rien ne tourne, rien ne s'écrit, la route ne sert rien. |
| `SPECIALISTS_MODE` | `collect` (défaut) : la mémoire se remplit, rien d'autre. `simulate` : dossiers et files, servis par un faux modèle interne. `live` : dossiers et files, servis par le lanceur. Toute autre valeur coupe tout. |
| `SPECIALISTS_PROVIDERS` | `claude,codex` par défaut. En retirer un le coupe sans toucher à l'autre. |
| `SPECIALISTS_VIEWERS` | Adresses qui voient `/specialistes`. Vide : l'écran répond « introuvable » à tout le monde. |
| `SPECIALISTS_RUNNER_TOKEN` | Jeton propre au lanceur du pilote. Il ne sert que sa file ; le jeton du lanceur du matin n'ouvre pas cette route, et celui-ci n'ouvre pas la sienne. |

Mise en service par étapes, chacune réversible en changeant une ligne du `.env` puis en redémarrant l'app :

1. `SPECIALISTS_ENABLED=1` seul : la mémoire par titre se remplit. Aucun dossier, aucune tâche.
2. `SPECIALISTS_MODE=simulate` : tout le circuit tourne en séance réelle avec un faux modèle. C'est l'étape qui donne les vrais délais et les vrais volumes du NAS. Ses « avis » ne veulent rien dire et n'entrent jamais dans le bilan.
3. `SPECIALISTS_MODE=live` avec le jeton et le lanceur : premiers appels réels, trois signaux par séance au plus.

**Arrêt** : retirer `SPECIALISTS_ENABLED` et redémarrer. Plus aucun signal n'est pris en charge et la route répond « off » ; une réponse qui arriverait encore n'est pas écrite. Pour clore tout de suite les tâches ouvertes sans redémarrer : `POST /api/admin/specialists` avec `{"stop": true}` et le jeton d'administration. Les données restent en base pour le diagnostic. La migration n'ajoute que des tables : l'application d'avant tourne sur la même base.

## Protocole 1, figé avant le premier appel

Dans `protocol.ts`. Toute retouche incrémente `PROTOCOL_VERSION` (sélection, délais, plafonds, contenu du dossier) ou `PROMPT_VERSION` (consigne et contrôle de la réponse), et la mesure repart de zéro.

| Règle | Valeur |
|---|---|
| Point de départ | Les seules lignes de `radar_signals`, version courante du Radar. Aucun déclenchement sur un article seul. |
| Question | Suivre ou passer le signal, dans son sens, pendant une heure. Sur le titre seul : aucun contrat. |
| Délai d'un avis | Validé dans les 90 s après la détection ET avant l'ouverture de la bougie d'entrée. Sinon : avis tardif, gardé à part. |
| Durée d'un appel | 60 s au plus, jamais au-delà de l'heure limite ; pas lancé s'il reste moins de 10 s. |
| Fenêtre utile | De l'ouverture à une heure avant la clôture (13 h les demi-séances) : l'heure de mesure doit tenir dans la séance. |
| Même titre | Un second signal du même titre dans l'heure est journalisé et écarté, même en sens inverse. |
| Appels réels | Le premier signal admissible de chaque tiers de la fenêtre utile : trois par séance. 3 appels par auteur et par jour, 30 par mois (jours et mois de New York). |
| Places | Une par auteur en réel, deux sur le faux modèle. |
| Dossier | 6 000 caractères au plus. 12 bougies de 5 min terminées, 6 actualités au plus sur 72 h. |
| Réponse | Décision, une phrase de justification, un risque contraire, blocs du dossier utilisés. |
| Premier bilan | Pas avant 30 séances et 60 signaux jugés par les deux auteurs ; sous 90 % de couverture, régler d'abord la technique. |

## Parcours d'un signal

1. **Mémoire.** Toutes les cinq secondes en séance, le moteur relit `radar_scans` : chaque relevé de presse est journalisé (source lue ou muette) et ses titres deviennent des faits datés du relevé qui les a portés. Un article daté après son propre relevé est écarté.
2. **Admission** (`admission.ts`). Un signal dont l'issue n'est pas encore inscrite au laboratoire, ou dont le relevé de presse vient d'être réécrit par le Radar, attend le passage suivant, tant qu'un avis peut encore arriver à temps. Un nouveau signal du Radar est admis ou écarté, motif à l'appui : autre version du Radar, donnée indispensable absente, jour sans séance, hors fenêtre, même titre dans l'heure, vu trop tard, place du tiers déjà prise, aucun auteur disponible. En réel, les signaux sont traités un par un dans l'ordre de détection.
3. **Dossier** (`dossier.ts`). Rien de futur : une bougie doit être terminée à la coupure, une actualité publiée ET vue avant elle, la photo d'options antérieure au jour. « Source indisponible » n'est jamais confondu avec « aucun article », ni « date inconnue » avec « aucune date ». Le dossier et les tâches des deux auteurs sont écrits ensemble.
4. **Files** (`queue.ts`, `store.ts`). Le lanceur réserve la tâche la plus urgente de la file de son auteur. Réservation = tentative + bail + débit du budget. Le modèle tourne hors transaction, sans outil.
5. **Dépôt.** Seule la réponse de la tentative en cours, avant la fin du bail, est acceptée, puis contrôlée (`answer.ts`) à deux niveaux.
   - **Refus** de toute la réponse sur preuve nette : pas de décision lisible, un lien, un contrat écrit en code (symbole OCC, « 450C »). Un refus est un incident, jamais une abstention.
   - **Retrait du seul texte** sur soupçon : un ordre ou un niveau à viser, une option à traiter (dont « strike » ou prix d'exercice), un chiffre qui n'est pas une valeur du dossier. Les heures et dates du dossier (« 10:05 », « 2027-01-27 ») et ses échelles (score sur 100, 30 premières minutes, 72 h) sont reprises telles quelles sans être prises pour des nombres inventés. Ces filtres lisent du français courant et se trompent parfois (« objectif de cours relevé ») : la décision reste donc comptée, la phrase n'est ni gardée ni montrée. S'ils coûtaient l'avis, chaque faux positif consommerait un appel et l'échantillon pencherait vers les signaux sans actualité.
   - Les blocs cités qui n'existent pas dans le dossier sont ignorés.

États d'une tâche : en attente d'une place, en attente de la réponse, **avis reçu à temps** (le seul qui entre dans la mesure), hors délai (avis trop tard, jamais lancé, appel sans réponse), réponse refusée, indisponible (échec déclaré, auteur suspendu, plafond atteint), pilote coupé.

Après une coupure, on ne sait pas si un modèle a été appelé : l'appel reste compté et n'est jamais relancé. Après un refus du service (limite d'usage, crédits, accès, connexion), l'auteur est suspendu jusqu'au lendemain ; aucun repli vers une voie payante n'existe.

## Exemple de dossier

Séance **fabriquée** pour les essais (cours et titres de presse inventés) ; c'est le texte exact remis aux deux auteurs.

```
DOSSIER TSLA
Signal de HAUSSE retenu par le Radar le 2026-12-31 à 10:00:20, heure de New York.
Question : suivrais-tu ce signal pendant 1 h, à partir de l'ouverture de la bougie de 10:05 ?

[S] Signal : Cassure 20 bougies + Franchissement VWAP, bougies de 5 min, score 90 sur 100, volume 2,30 fois celui du même créneau, pression 0,80 (de −1 à +1), cours 439,58, VWAP 438,26.
[M] Marché : régime haussier, volatilité basse ; force relative sur 30 min face au SPY : +0,31 point ; horizons dans le même sens : 5, 15 min.
[N] Niveaux : plus haut de séance 439,93 ; plus bas de séance 437,65 ; fourchette des 30 premières minutes 437,65 à 439,93 ; séance précédente : clôture 438,00, haut 438,35, bas 436,86 ; niveau qui invalide le signal 438,96 ; variation depuis la clôture précédente +0,36 %.
[B] Bougies de 5 min terminées (heure de New York, ouverture, haut, bas, clôture, volume) :
09:30 438,00 438,61 437,65 438,26 40000
…
09:55 439,31 439,93 438,96 439,58 55000

Actualités connues à la détection (source lue il y a 110 s) :
[A1] publiée il y a 110 min · Reuters · « Tesla relève ses livraisons du trimestre »
[A2] publiée il y a 3 h · MarketWatch · « Un analyste relève son avis sur Tesla »
[R] Résultats : prochaine publication le 2027-01-27.
Options : aucune photo disponible.
```

Réponses de l'essai (écrites à la main, aucun modèle) : Claude, 14 s après la détection — SUIVRE, « Livraisons relevées avant le signal et cassure sur volume. », risque « La nouvelle peut être déjà dans le cours. », blocs S, A1, N. Codex, 22 s — PASSER, « Le cours est déjà loin de sa fourchette d'ouverture. », blocs S, M.

Les liens des articles ne sont ni chargés ni montrés au modèle. Aucun secret, identifiant d'utilisateur, portefeuille ou cotation privée n'entre dans un dossier.

## Mesure et exemple de bilan

La référence est l'issue Radar **en direct** à 1 h du même signal, telle que le laboratoire la mesure (`signal_outcomes`, entrée à l'ouverture de la bougie suivante, mêmes coûts). Le pilote ne refait aucun calcul de prix. Pour chaque avis reçu à temps : le net du Radar si l'auteur dit suivre, zéro s'il dit passer. L'écart apparié vaut donc zéro pour « suivre » et l'opposé du net du Radar pour « passer ».

Sur les mêmes séances **fabriquées** (trois séances, neuf signaux — des chiffres d'essai, pas un résultat) :

| Auteur | Attendus | À temps | Suivre | Passer | Manquants | Couverture | Radar seul | Radar filtré | Écart [95 %] |
|---|---|---|---|---|---|---|---|---|---|
| Claude | 9 | 8 | 6 | 2 | 1 | 89 % | +0,04 % | +0,13 % | +0,09 % [0,00 ; +0,16] |
| Codex | 9 | 7 | 4 | 3 | 2 | 78 % | +0,09 % | +0,05 % | −0,05 % [−0,42 ; +0,07] |

Lecture rendue par l'app : « effectif insuffisant, rien à conclure », pour les deux. Sur 7 signaux jugés par les deux : même avis dans 57 % des cas, écart Claude − Codex +0,15 % [0,00 ; +0,42]. Deux avis de Codex dans ce jeu ont eu leur texte retiré (ils parlaient d'une option à traiter) : ils comptent, leur phrase n'est pas montrée.

Ce que le bilan ne dira pas : si un gain vient de la mémoire (les actualités) ou du seul filtrage — il faudrait interroger le même auteur avec et sans actualités, ce qui est un essai distinct ; ni ce que vaudrait une option — le pilote juge le titre.

## Limites, et ce qui n'a jamais tourné en vrai

- Aucun appel réel : ni `claude -p` ni `codex exec` n'ont répondu à un dossier. On ne sait pas s'ils répondent en 60 s depuis le NAS, ni ce que leurs réponses valent.
- Le délai de 90 s part de la détection par le Radar, qui arrive elle-même 15 à 45 s après la clôture de la bougie. Le Radar traite ses titres par groupes de trois : ce circuit n'a pas été touché.
- La mémoire dépend du Radar : lecteur arrêté, un relevé manqué n'est pas rattrapé, et l'article n'est daté que du relevé suivant.
- Jours fériés et demi-séances viennent du calendrier des idées IA (`ideas/calendar.ts`, à actualiser avant fin 2028) et de `ny-time.ts`.
- Les deux lignes de commande partagent les abonnements utilisés pour travailler : un plafond de l'app ne protège pas leur solde.
- Le contrôle du texte d'un avis est un filtre de mots. Il retire parfois une phrase innocente et laisse passer des tournures qu'il ne connaît pas ; rien n'est exécuté à partir de ce texte, et seule la décision est mesurée.
- Une consigne cachée dans un titre de presse peut, au pire, retourner un « suivre » en « passer » : les caractères invisibles et les adresses sont retirés des titres, mais un titre reste du texte venu de l'extérieur.

## Vérifier

```sh
# Contrôles purs (dans le job checks de la CI)
node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/checks/check-specialists.ts
# Lanceur, hors ligne : fausse app, fausses lignes de commande (dans le job checks)
node infra/ai-runner/test_specialists.mjs
# De bout en bout sur une base éphémère du Postgres de dev (local, hors CI)
node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs --loader ./test/stub-auth-loader.mjs test/check-specialists-db.mjs
```

État du pilote sans passer par l'écran : `POST /api/admin/specialists` avec `{"state": true}`, ou la clé `specialists` de `GET /api/admin/health`.
