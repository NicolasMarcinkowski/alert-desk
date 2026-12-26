# Cadrage — suivre une idée d'option jusqu'à la sortie

Claude, 24 décembre 2026. Recherche seule : aucun code de l'app n'a été modifié.
Trois niveaux de preuve : **vérifié dans le code**, **calculé**, **non vérifié**.

## 1. Réponse courte

- La réactivité à la sortie se construit avec le moteur d'alertes existant, pas avec une IA dans la boucle. Le moteur réagit au tick ; une IA répond en 10 à 60 secondes.
- L'app sait déjà presque tout faire pour les sorties sur le cours de l'action. Il manque le lien « j'ai suivi cette idée », l'expiration des alertes et l'estimation de la prime.
- En 0DTE, une option à la monnaie double sur +0,6 % du sous-jacent et perd la moitié sur −0,45 % (calculé, section 3). Aucune alerte lue par un humain ne tient ce rythme : la sortie doit être un ordre posé chez IBKR dès l'achat.
- À partir de 7 jours d'échéance, la prime estimée depuis le cours en direct est assez précise pour des seuils du type +100 % / −50 %, à condition de rester sur des contrats proches de la monnaie.

## 2. Ce qui existe déjà (vérifié dans le code)

| Brique | Où | État |
| --- | --- | --- |
| Alerte de prix sur le sous-jacent, évaluée à chaque tick | `src/lib/engine/alert-evaluator.ts:225-256` | Prête : sert telle quelle pour objectif, stop et invalidation |
| Déclenchement atomique, état final écrit avant l'envoi | `alert-evaluator.ts:379-420` | Prêt (voir le risque R3 de la revue de l'app) |
| Cours en direct des actions US | `src/lib/marketdata/finnhub.ts:38` (websocket, 50 symboles) | Prêt si `FINNHUB_API_KEY` est posée en production |
| Cours d'un contrat d'option | `src/lib/marketdata/yahoo.ts:23-28`, relevé toutes les 30 s (`src/lib/engine/runtime.ts:6,31`) | Existe, mais différé d'environ 15 minutes |
| Alerte sur le P&L d'une position, options comprises | `alert-evaluator.ts:242-255` | Existe, sur ce cours différé, et seulement une fois la position importée |
| Saisie manuelle d'une option (strike, échéance, call/put) | `src/lib/manual-orders.ts:24-44` | Existe, comptes manuels uniquement (invariant 5) |
| Import des ordres IBKR | `src/app/api/cron/intraday/route.ts` | Toutes les 15 minutes en séance |
| Conseil d'option par règle (échéance, delta) | `src/lib/setups/strategies.ts:305,391,455,514,581` | Texte seul : 21 à 60 jours selon la règle, sortie à 21 jours restants |
| Mesure d'une idée « franchit tel niveau » | `src/lib/outcomes/types.ts:36-39` (`level_cross`) | Prête pour mesurer des alertes d'entrée ; sources limitées à RADAR et SETUPS (`:21`) |
| Appel d'une IA avec plafond mensuel atomique | `src/lib/radar/analysis.ts` | Modèle à reprendre |
| Passerelle IBKR en lecture seule | `infra/ibkr/feed.py`, `infra/ibkr/compose.yaml` | SPY et QQQ seulement, barres de 5 secondes, aucun contrat d'option |

Ce qui manque :

- Aucun lien entre une idée (signal, alerte déclenchée) et un trade réel. `AlertEvent` et `RoundTrip` ne se connaissent pas.
- `AlertRule` n'a ni date d'expiration, ni origine, ni note, ni rattachement à un plan.
- `src/lib/options/black-scholes.ts` n'exporte que `normCdf`, `gamma` et `delta` : pas de prix, pas d'inversion de la volatilité.
- Aucune alerte fondée sur le temps (jours restants, date limite).

## 3. Ce que disent les chiffres (calculé)

Black-Scholes, call, volatilité implicite de 35 %, taux nul. « Erreur » = écart sur la prime si la volatilité réelle s'écarte de 10 % en relatif de celle retenue (35 % → 38,5 %).

| Échéance | Delta | Mouvement du sous-jacent pour +100 % | Pour −50 % | Erreur d'estimation | Perte de temps par jour |
| --- | --- | --- | --- | --- | --- |
| 0DTE (6 h restantes) | 0,50 | +0,58 % | −0,45 % | 10 % | sans objet |
| 1 jour | 0,50 | +1,16 % | −0,89 % | 10 % | sans objet |
| 7 jours | 0,65 | +3,8 % | −2,7 % | 6 % | −4,6 % |
| 7 jours | 0,50 | +3,0 % | −2,3 % | 10 % | −7,6 % |
| 7 jours | 0,30 | +2,3 % | −1,9 % | 19 % | −13,7 % |
| 14 jours | 0,50 | +4,2 % | −3,2 % | 10 % | −3,8 % |
| 30 jours | 0,65 | +7,6 % | −5,3 % | 6 % | −1,1 % |
| 45 jours | 0,65 | +9,1 % | −6,4 % | 7 % | −0,7 % |

Trois conclusions :

1. **0DTE** : les seuils de sortie se franchissent sur un demi-pour-cent du sous-jacent, donc en quelques minutes sur un titre comme NVDA. Entre la notification et l'ordre passé à la main, la prime a déjà changé de régime.
2. **Sept jours et plus** : il faut 2 à 4 % de mouvement pour atteindre un seuil. Une alerte reçue en quelques secondes laisse le temps d'agir.
3. **L'erreur d'estimation dépend du delta, presque pas de l'échéance** : 6 % de la prime à delta 0,65, 10 % à la monnaie, 19 % à delta 0,30. L'estimation convient aux contrats que le playbook conseille (delta 0,60 à 0,75) et devient médiocre loin de la monnaie.

Limite : c'est un calcul de sensibilité, pas une mesure sur cotations réelles. La base locale n'a pas d'historique d'options en séance normale. La mesure réelle est prévue dans le lot B.

## 4. Ce qu'il faut construire

### Lot A — Le plan suivi et ses alertes de sortie

- **Bouton « J'ai suivi »** sur un signal (`/setups`), un signal radar ou une alerte déclenchée. Trois champs à saisir : contrat (strike, échéance, call/put), prime payée, quantité. Le cours du sous-jacent est capturé à cet instant.
- **Nouvelle table `trade_plans`** : utilisateur, origine (règle, radar, IA, manuel), contrat, prime et cours d'entrée, plan figé (objectif et stop sur le sous-jacent, date limite), état (ouvert, clos, expiré).
- **`alert_rules` gagne trois colonnes** : rattachement au plan, date d'expiration, note affichée dans la notification. Colonnes en snake_case par `@map` (invariant 6).
- **Alertes armées automatiquement** à la déclaration, avec les types de prix existants : objectif, stop, invalidation. Elles sont à un coup (réarmement manuel) et s'éteignent quand le plan se ferme.
- **Alerte de temps** : contrôle des jours restants dans la tâche de nuit et à l'ouverture (« il reste 21 jours : sortir ou rouler »).
- **Rattachement à l'ordre réel** : au passage de l'import IBKR, le plan est relié au trade ouvert sur le même contrat dans une fenêtre de temps autour de la déclaration. L'écart entre le prix déclaré et le prix exécuté est conservé.
- **Fermeture** : automatique quand le trade importé se clôt, ou immédiate par « J'ai vendu ».
- **Moins de 7 jours d'échéance** : le plan est accepté, mais l'app affiche à la place des seuils de prime la consigne « pose ton ordre de gain et ton stop chez IBKR maintenant », avec les deux prix calculés.

### Lot B — La prime estimée en continu

- **Deux fonctions pures** dans `black-scholes.ts` : prix d'une option, et volatilité implicite retrouvée depuis la prime payée. Contrôles numériques à la main dans `test/checks/`, comme pour les indicateurs.
- **Deux types d'alerte** : prime estimée au-dessus ou en dessous d'un seuil. Ils s'évaluent sur le tick du sous-jacent, avec la volatilité figée à l'entrée et recalée chaque nuit sur la chaîne.
- **Badge « ESTIMÉ »** à côté de la valeur, au même titre que LIVE ou FIGÉ (invariant 7).
- **Mesure de l'erreur intégrée** : la cotation Yahoo du contrat arrive avec 15 minutes de retard toutes les 30 secondes. On la compare à l'estimation faite 15 minutes plus tôt. L'écart médian s'affiche dans Réglages › Santé ; au-delà de 15 %, le plan est marqué « estimation peu fiable ».
- **Garde-fous fixés d'avance** : pas d'estimation sous 7 jours d'échéance, sous un delta de 0,35, ni quand une publication de résultats tombe avant l'échéance (la volatilité s'effondre après l'annonce).

### Lot C — Les vraies cotations par IBKR (facultatif)

- `feed.py` s'abonne aujourd'hui à SPY et QQQ. Il faudrait l'étendre aux seuls contrats suivis, lus dans un fichier que l'app écrit sur un second volume partagé.
- Il faut l'abonnement aux données d'options américaines (OPRA) sur le compte. IBKR donne 100 lignes de données simultanées par défaut, largement assez pour quelques contrats.
- Gain : sortie sur la prime réelle à quelques secondes près, et fin de la dépendance à l'estimation.

### Lot D — Les idées posées par l'IA

- Un appel par API, deux fois par jour et sur signal, sur le modèle de `radar/analysis.ts` avec plafond mensuel.
- L'IA renvoie une liste structurée d'alertes d'entrée (titre, niveau, sens, expiration, plan de sortie). L'app contrôle chaque ligne (titre de l'univers, niveau à distance plausible du cours, nombre plafonné) avant de l'insérer. L'IA n'a aucun accès à la base.
- Chaque alerte déclenchée est enregistrée dans le labo comme une nouvelle source, avec sa version de consigne et de modèle. Affichage « idée IA à l'essai », jamais « recommandation » (invariant 9).

## 5. Ce que l'IA fait et ne fait pas

| Tâche | Qui | Délai |
| --- | --- | --- |
| Voir le tick, comparer au seuil, notifier | Le moteur (code) | Moins de 2 secondes |
| Estimer la prime | Le moteur (code) | Immédiat |
| Écrire le plan à l'entrée, commenter le contexte, relire les positions suivies deux fois par jour | L'IA | 10 à 60 secondes, sans urgence |
| Passer l'ordre | Toi, ou un ordre déjà posé chez IBKR | 30 secondes à 2 minutes à la main |

IBKR sait déclencher un ordre sur une option quand le sous-jacent franchit un niveau (ordre conditionnel dans TWS). C'est le seul moyen d'être réellement réactif en 0DTE.

## 6. Préalables et risques

- **Trois défauts de la revue de l'app touchent ce lot** (`docs/revue-app-claude.md`) : R2 (annotations perdues quand le premier ordre d'un trade change, le rattachement casserait de la même façon), R3 (alerte automatique bloquée en « déclenchée »), R4 (cours périmé affiché LIVE). À corriger avant ou avec le lot A.
- **Clé Finnhub en production** : sans elle, les cours du sous-jacent sont différés de 15 minutes et tout le lot perd son intérêt. À vérifier dans Réglages › Santé.
- **Travaux de Codex en cours** : il a des modifications non validées sur `prisma/schema.prisma` et les fichiers d'options. Le lot A ajoute une migration : à faire après la sienne.
- **Chaîne Yahoo fragile** : le pré-remplissage du contrat depuis la chaîne est un confort. La saisie manuelle des trois champs reste le chemin fiable.
- **Aucune règle n'est validée à ce jour.** Ce lot donne de la discipline et de la mesure, pas un avantage.

## 7. Non vérifié

- Le prix actuel de l'abonnement OPRA pour un particulier : la recherche n'a pas donné de chiffre fiable. À lire sur la page des tarifs IBKR.
- Les ordres conditionnels dans IBKR Mobile, et la combinaison d'un ordre à deux sorties avec une condition sur le sous-jacent : la documentation trouvée ne couvre que TWS.
- La précision réelle de l'estimation en séance : seulement calculée, à mesurer par le lot B.

## 8. Décisions à prendre

1. Plancher d'estimation : 7 jours (ma proposition) ou 5.
2. Ordre : A puis B, C seulement si l'estimation se révèle insuffisante, D en dernier.
3. Corriger R2, R3 et R4 avant le lot A, ou dans le même lot.

## 9. État au 25 décembre 2026 — lot A livré dans l'arbre de travail

Rien n'est validé dans git : à relire et à valider par Nicolas.

Fait :

- Corrections R2, R3 et R4 de la revue de l'app, plus un défaut trouvé pendant la vérification : une connexion Finnhub refusée faisait déborder la pile du serveur à chaque tentative (`src/lib/marketdata/finnhub.ts`).
- Plan suivi : `src/lib/plans/`, routes `/api/plans`, bouton « J'ai suivi » sur les signaux de `/setups` et sur les alertes déclenchées depuis moins de 24 heures, bloc « Plans suivis » sur `/positions`, migrations `20261224222906_trade_plans` et `20261225190543_trade_plans_trim`.
- Revue de code du lot, puis corrections : un trade déjà clos avant la déclaration n'est plus rattaché ; le plan suit le trade quand son ordre d'ouverture change ; clôture et suppression en une transaction ; un plan en échec n'arrête plus l'entretien des autres ; plafond de 10 tags à l'héritage des annotations ; une panne réseau ne bloque plus les fenêtres.
- Contrôles : 65 assertions (`test/checks/check-plans.ts`, `check-annotations.ts`) et un scénario réel en base de développement, rejoué après la revue.

Écarts par rapport à la section 4 :

- `alert_rules` ne gagne qu'une colonne, `expires_at`. Le lien au plan et la consigne vivent dans `params` (`managedBy: "plans"`), comme les alertes de niveaux des signaux. Ces règles ne s'affichent pas dans `/alertes` : elles se gèrent depuis le plan et sont supprimées à sa clôture.
- Le plan ne porte ni note ni résultat. Annotations et P&L restent dans le journal, sur le trade rattaché. « J'ai vendu » clôt le plan sans demander de prix.
- Le nom de la règle suivie n'est PAS écrit dans la stratégie du journal : cette colonne n'accepte que la liste de `lib/strategies.ts`. Le lien reste en base (`trade_plans.round_trip_id`, `origin_id`) pour un affichage futur.
- Le bouton n'est pas posé sur la page Radar (page de Codex).
- Aucun champ d'expiration dans le formulaire des alertes ordinaires : la colonne ne sert pour l'instant qu'aux alertes des plans.
- L'alerte de temps passe par le moteur (toutes les 60 secondes), pas par la tâche de nuit, que Codex modifie en ce moment.

Ajouts du 26 décembre 2026, inspirés du dépôt « AI Trading Desk » (maquette : https://claude.ai/artifact/P9FFU1dxyz3nwXhHeM8AQX) :

- Règles de risque de l'utilisateur et chiffres de l'ordre dans la fenêtre « Avant d'acheter » (`src/lib/plans/risk.ts`, `context.ts`). Le contrôle informe, il ne bloque pas.
- Brief du matin sur les canaux de notification et sur l'accueil (`brief.ts`, `brief-job.ts`).
- Interface « pupitre » : bandeau de séance dans l'en-tête, sections numérotées, grands chiffres sur filets, cartes de plan à rail de prix, tampons d'état. Les plans s'affichent maintenant sur l'accueil et plus sur `/positions`.
- Migration `20261226102909_risk_rules_brief` (quatre colonnes sur `users`).
- Non repris de la maquette : la « prochaine annonce » du bandeau, faute de calendrier macro dans l'app.

Lot B livré le 26 décembre 2026 (prime estimée) :

- `price` et `impliedVol` dans `src/lib/options/black-scholes.ts` ; `src/lib/plans/estimate.ts` (garde-fous, estimation, sorties sur prime) ; `estimate-tracker.ts` (mesure d'écart) ; migration `20261226111323_plan_entry_iv`.
- Sur la carte : prime estimée, gain ou perte estimé, badge ESTIMÉ, écart mesuré ou tampon « Estimation peu fiable ». Dans la fenêtre « J'ai suivi » : sorties à + x % et − y % de la prime.
- Écarts par rapport à la section 4 : la volatilité reste figée à l'entrée (pas de recalage nocturne sur la chaîne, que Codex modifie) ; les sorties sur prime réutilisent les types d'alerte de prix au lieu de deux nouveaux types ; l'écart mesuré s'affiche sur la carte et non dans Réglages › Santé ; il n'est mesuré que si le contrat est détenu en position, pour ne pas ajouter d'appels Yahoo.
- La précision réelle en séance reste à observer : l'écart se mesurera sur les premiers vrais plans.

Lot D livré le 26 décembre 2026 (idées IA à l'essai) :

- `src/lib/ideas/` (photo du marché, consigne, appel du modèle, contrôle, passage quotidien), onglet Idées IA de `/setups`, inscription dans Réglages › Notifications, route `POST /api/admin/ideas`, migrations `20261226145505_ai_ideas` et `20261226145629_ai_ideas_entry_from_direction`, dépendances `@anthropic-ai/sdk` et `zod`.
- Un passage par jour de bourse, avant l'ouverture, et non deux passages plus un sur signal : c'est la version la plus simple, à élargir si elle sert.
- L'entrée est toujours un franchissement dans le sens de l'idée (au-dessus pour un call, en dessous pour un put) : la mesure d'issue commune ne sait pas dater un achat sur repli.
- NON VÉRIFIÉ : l'appel réel au modèle. Aucune clé `ANTHROPIC_API_KEY` n'est configurée ; tout le reste a été exercé avec une réponse factice. Le premier appel réel est à faire par `POST /api/admin/ideas` avec `{"force": true}`.

Compléments du 26 décembre 2026 au soir :

- **Recalage de la volatilité** (prévu en section 4, écarté du lot B) : `src/lib/plans/recalibrate.ts`, après chaque clôture, sur le milieu de fourchette du contrat lu dans la chaîne Yahoo. Trois refus fixés d'avance : chaîne qui n'est pas du jour, fourchette au-delà de 15 % du milieu, volatilité qui double ou se divise par deux. Migration `20261226170740_plan_current_iv`. Le module lit `fetchOptionsChain` de Codex sans le modifier ; si sa signature change, la compilation le signale.
- **Calendrier macro** : `src/lib/marketdata/macro-calendar.ts`, dates officielles 2027 (inflation, emploi, Fed) relevées sur bls.gov et federalreserve.gov. Le bandeau affiche l'annonce du jour ou du lendemain, le brief du matin en fait sa première ligne. À compléter fin 2027.
- **Lot C toujours en attente**, pour la raison de départ : il ne se justifie que si l'écart mesuré de la prime estimée dépasse 15 %, et aucun plan réel n'a encore produit de mesure. Il demande en plus la passerelle IBKR en service et un abonnement aux cotations d'options, que je ne peux pas essayer ici.

Lot C livré le 26 décembre 2026 au soir (prime réelle par la passerelle IBKR), à la demande de Nicolas et sans attendre la mesure d'écart :

- `infra/ibkr/feed.py` suit les contrats des plans ouverts du titulaire (second volume `market-wanted`), `src/lib/plans/real-quotes*.ts` les relève toutes les 3 secondes, la carte et les sorties sur prime utilisent la cotation quand elle a moins de 60 secondes et une fourchette d'au plus 15 % du milieu.
- Volontairement limité : les garde-fous de création des sorties sur prime (7 jours, delta, résultats) ne sont PAS levés pour le titulaire. Chaque sortie garde ainsi l'estimation en secours ; les lever demanderait d'abord une alerte « passerelle muette ».
- NON VÉRIFIÉ sur une vraie passerelle : il faut le compte, la double authentification et l'abonnement OPRA. Vérifié : le service Python avec la bibliothèque IBKR simulée (dans son image Docker), les droits des volumes, et toute la chaîne côté app avec un fichier de cotations écrit à la main.

Idées IA sur abonnement, 26 décembre 2026 au soir (demande de Nicolas : pas de crédits d'API pour l'instant, garder le mode API) :

- `infra/ai-runner/` : conteneur facultatif qui appelle Claude Code et Codex en ligne de commande sur leurs abonnements, et rapporte leurs réponses à la route admin. Deux auteurs, deux passages par jour, mesurés sous deux clés (`idee_ia_claude`, `idee_ia_codex`). Migration `ai_ideas_provider`.
- Le tableau du matin porte trois mesures d'options (volatilité implicite, son rang, put/call) quand la photo nocturne existe. `PROMPT_VERSION` reste à 1 : aucune idée n'avait encore été enregistrée ailleurs que dans les essais, effacés.
- Vérifié pour de vrai sur le poste : un passage de Claude Code sur l'abonnement (3 idées proposées, 3 retenues). Codex n'a PAS répondu : le compte renvoyait « out of credits » ; seul son chemin d'échec est vérifié. Non vérifié : le lanceur sur le NAS (jeton `claude setup-token`, connexion de Codex par code, bac à sable de Codex dans Docker).

Vérification visuelle faite le 26 décembre (procédure « Voir les écrans » de `.claude/skills/verify-app/SKILL.md`) : accueil, fenêtre « J'ai suivi », Journal › Performance, Signaux, Radar, Réglages, Alertes, en large et sur téléphone pour l'accueil et la fenêtre.
