# Revue de l'application

Claude, 24 décembre 2026. Revue du code de l'arbre de travail (commit 3a0db92 plus le travail en cours de Codex), en lecture seule : rien n'a été modifié.

Méthode : quatre relectures parallèles (interface, parcours, technique, superflu), puis recoupement des constats principaux dans le code. Un constat marqué ✔ a été relu par moi ; les autres viennent d'une seule relecture. Chemins relatifs à `src/`. Personne n'a vu l'application tourner : le rendu réel, le mobile et la base de production ne sont pas vérifiés.

## Verdict

- **Le socle est sain.** `yarn lint` et `tsc --noEmit` passent sans avertissement. Aucune faille d'accès sur les 30 routes. Les invariants 1, 3, 5, 6 et 8 de `CLAUDE.md` sont respectés partout. Aucune dépendance inutile, aucun TODO, aucun code commenté.
- **Le défaut principal est d'usage, pas de code.** Le haut de l'accueil et deux des six entrées du menu principal portent les « recommandations », qui n'affichent rien tant qu'aucune règle n'est validée. La question « est-ce que ça marche ? » reçoit quatre réponses dans trois unités, sur quatre écrans.
- **Onze risques à corriger**, dont deux sérieux (section 1).
- **Peu de code mort** : environ 370 lignes supprimables sans discussion, plus la chaîne IBKR à trancher (section 2).
- **Il manque une boîte de composants.** Pastilles, tableaux, boutons, états vides et formats de nombres sont réécrits écran par écran (section 4).

## 1. Risques à corriger

| # | Gravité | Constat | Preuve | Correction | Effort |
| --- | --- | --- | --- | --- | --- |
| R1 ✔ | Haute | Les issues « labo » des signaux journaliers à entrée « ouverture suivante » ne mesurent pas le trade annoncé. Le scanner déclare le signal vers 15 h 46 NY ; la mesure entre à la bougie 5 minutes suivante, le jour même, alors que le rejeu et la notification parlent de l'ouverture du lendemain. Passé 15 h 55, la même règle entre bien le lendemain. | `lib/setups/scanner.ts:534-542`, `lib/outcomes/measure.ts:136-143`, `lib/setups/replay.ts:100-107` | Règle d'entrée « ouverture de la séance suivante » distincte, avec incrément de version (on ne recalcule pas l'existant). | M |
| R2 ✔ | Haute | Les annotations du journal peuvent être perdues (invariant 2). Un round-trip est identifié par son premier fill. Importer un historique plus ancien ou antidater un ordre manuel change ce premier fill : un nouveau trip est créé, l'ancien, vidé, est supprimé avec ses notes. | `lib/sync/round-trips.ts:134-141`, `:198-225` | Reporter stratégie, tags, notes et note sur le trip qui reprend les exécutions avant de supprimer l'orphelin. **Corrigé le 25 déc. 2026, vérifié en base.** | M |
| R3 ✔ | Moyenne | Une alerte automatique peut rester bloquée en « déclenchée » (invariant 4). Le tir écrit TRIGGERED, crée l'événement, puis seulement COOLDOWN ; un échec entre les deux n'est jamais rattrapé. | `lib/engine/alert-evaluator.ts:379-420`, `:440-445` | Écrire l'état final dans la mise à jour atomique du tir. **Corrigé le 25 déc. 2026, vérifié en base.** | S |
| R4 ✔ | Moyenne | La watchlist affiche LIVE sur un cours figé (invariant 7) : elle ne teste ni l'âge du cours ni la connexion. | `components/watchlist/WatchlistTable.tsx:149-151` ; référence `components/positions/LivePositionsTable.tsx:59` | `marketFreshness(quote, false, connected)`. **Corrigé le 25 déc. 2026, non vu à l'écran.** | S |
| R5 | Moyenne | Une recommandation est marquée notifiée même si aucun envoi n'a abouti : l'envoi ne lève pas d'erreur. | `lib/setups/scanner.ts:154-160`, `:270-279`, `:556-564` | Dater `notifiedAt` seulement après une livraison réussie. | S |
| R6 | Moyenne | La santé affiche « ok » quand une tâche échoue sans lever d'erreur ; à l'inverse, une exception dans la photo des options fait sauter le reste de la tâche de nuit. | `lib/sync/orchestrator.ts:300-313`, `lib/ops/heartbeat.ts:56-63`, `app/api/cron/nightly/route.ts:48-109` | État « dégradé » tiré des compteurs, un bloc d'erreur par étape. | S |
| R7 ✔ | Moyenne | Trois listes de titres. La tâche de nuit photographie les options de 6 titres ; le scanner lit le rang de volatilité des ETF de la liste de 20 : IWM n'en aura jamais. Le radar redéclare les 20 mêmes titres. | `lib/setups/strategies.ts:35-42`, `lib/rules/all.ts:20-41`, `lib/radar/patterns.ts:5-8`, `app/api/cron/nightly/route.ts:68-70`, `lib/setups/scanner.ts:413-415` | Un seul module d'univers. | S |
| R8 ✔ | Moyenne | Le budget Yahoo « commun » ne couvre pas la chaîne d'options (trois appels directs). Une alerte sur un symbole inexistant est acceptée, puis interrogée toutes les 30 secondes sans fin. | `lib/marketdata/options-chain.ts:89,101,162`, `app/api/alerts/route.ts:91-96` contre `app/api/watchlist/items/route.ts:27-33` | Passer par le portillon, vérifier le symbole à la création, mémoriser les échecs. | M |
| R9 ✔ | Moyenne | La devise de base est écrite en dur en euros sur Positions, Journal et Alertes, alors que l'accueil et Analytics lisent celle du compte. | `app/(app)/positions/page.tsx:72`, `app/(app)/journal/page.tsx:61` | Passer la devise du compte partout. | S |
| R10 ✔ | Moyenne | Le P&L net est calculé à six endroits avec des règles différentes. Les indicateurs du Journal additionnent toutes les exécutions mais comptent les gagnants sur les 200 derniers trades. | `lib/db/queries.ts:236`, `:259-276`, `:408-432`, `lib/db/analytics.ts:79-122` | Une fonction pure de P&L net et une sélection de comptes partagées. | M |
| R11 ✔ | Basse | Un signal promu en recommandation ne redescend jamais si sa règle perd sa validation. Base de dev : aucun cas. Base de production : non vérifiée. | `lib/setups/scanner.ts:349-363` | Rétrograder les signaux ouverts quand la règle n'est plus validée. | S |

## 2. Superflu

### Supprimable sans décision ✔

- Quatre composants que plus rien ne monte depuis eb357b0, 242 lignes : `components/dashboard/MarketOverview.tsx`, `MarketChart.tsx`, `LiveMarket.tsx`, `components/ui/EquityCurve.tsx`.
- Champs de `getDashboard` jamais affichés (`mtdWinRate`, `feesMtdBase`, `equityCurve`, `recentExecutions`, `hasAccounts`) : deux requêtes Prisma tournent pour rien à chaque affichage de l'accueil (`lib/db/queries.ts:300-326`).
- `GET /api/settings` : seul le PATCH est appelé (`components/settings/TradingPanel.tsx:29`).
- Exports sans usage : `STRATEGIES` et `STRATEGY_LABELS` (`lib/setups/strategies.ts:600`, `:73`), `delta` et `normCdf` (`lib/options/black-scholes.ts:56`, `:19`), `isIndicatorType` et `isOptionType` (`lib/engine/alert-evaluator.ts:53-57`), `nextBarBoundary` (`lib/outcomes/repository.ts:283`).
- Schéma : valeurs `SyncKind.RECONCILE` et `SyncStatus.PARTIAL` jamais utilisées ; `sortOrder` jamais écrit ; deux index redondants (`BrokerAccount @@index([userId])`, `PositionSnapshot @@index([brokerAccountId, date])`). Une seule migration.
- `components/ui/PagePlaceholder.tsx` n'exporte plus que `PageTitle` : à renommer.
- CI : `check-radar.mjs` et `check-skill-radar.mjs` tournent deux fois par push (`deploy.yml` et `skills-review.yml`).

### À trancher

| Élément | État | Options |
| --- | --- | --- |
| Chaîne IBKR en direct (`infra/ibkr/`, `app/api/market/ibkr`, étape du déploiement, `IBKR_OWNER_EMAIL`) ✔ | Plus aucun écran ne l'affiche depuis la refonte de l'accueil du 23 décembre (eb357b0) | Remonter le bandeau, ou supprimer la chaîne (environ 225 lignes) |
| Tables `cash_balances`, `cash_transactions`, `corporate_actions`, `flex_statement_raw` | Écrites à chaque import, jamais lues | Garder comme archive, ou retirer l'import (environ 150 lignes) |
| Modèles `Session` et `VerificationToken` | Sessions en JWT, tables jamais touchées | Supprimer si l'adaptateur Auth.js le permet |
| Onglet Allowlist des réglages | Lecture seule ; l'écran de connexion le dit réglable | Supprimer l'onglet, corriger le texte |
| Carte Trade Republic « BIENTÔT » | Aucune fonction derrière | Supprimer |
| Assistant « Saisie manuelle » | Le compte manuel est créé d'office et le formulaire n'envoie jamais de compte | Supprimer l'assistant |
| `PATCH /api/accounts/[id]` | Aucun bouton, mais seul moyen de renouveler un jeton Flex | Ajouter le bouton plutôt que supprimer |

### Documentation périmée

- `README.md` date de juillet : il cite `/api/quotes` qui n'existe pas, ignore setups, radar, labo, classement et options, et double `CLAUDE.md`. À réduire à dix lignes qui renvoient à `CLAUDE.md`.
- `CLAUDE.md:32` annonce un bandeau IBKR qui n'est plus monté ; `:85` range encore grecques et IV en piste v2 ; `MARKET_HOURS_UTC` et `IBKR_ACCOUNT_TIMEZONE` n'y figurent pas.
- `.claude/skills/verify-app/SKILL.md:22` (`/api/quotes`) et `:32` (« ~80 assertions », environ 238 comptées) ; `.claude/skills/new-broker/SKILL.md:19` (`BrokerAccountsPanel`, devenu `ConnectorsPanel`) ; skills `.agents/` plateforme, options et déploiement en retard sur setups, snapshots et le job `checks`.
- `.claude/settings.local.json` (non suivi) garde des permissions résiduelles, dont un curl Yahoo avec un User-Agent de navigateur, contraire à `CLAUDE.md`. À nettoyer à la main.

## 3. Parcours et écrans

| Écran | Ce qu'il montre aujourd'hui | Proposition |
| --- | --- | --- |
| Accueil | En tête, un bloc « Recommandations » vide ✔ ; puis indicateurs, échéances, alertes récentes | Garder ; masquer le bloc vide ; titrer « Accueil » |
| Recommandations (`/setups`) | « À saisir (0) », seul contenu : le tableau en observation ✔ | Fusionner avec Classement en « Signaux », hors menu principal |
| Classement | 21 fiches, aucune validée, sous le titre « Ce qui marche » | Onglet « Règles » de Signaux |
| Positions | Utile tel quel | Garder |
| Journal | Utile ; quatre indicateurs en double d'Analytics | Garder, absorbe Analytics |
| Alertes | Utile tel quel | Garder |
| Watchlist | Utile au quotidien, rangée sous « Plus » | Remonter au menu principal |
| Analytics | Huit indicateurs, six cartes ; courbe vide sans compte IBKR | Onglet « Performance » du Journal |
| Radar | Six blocs, dont un comparatif exploratoire et un résultat simulé | Reléguer, réduire au tableau de scan |
| Laboratoire | Dix colonnes, six filtres, clés techniques, aucune action | Hors menu, lié depuis Signaux et Radar |
| Options | Deux cartes en lecture seule sous un avertissement | Reléguer |
| Réglages | Cinq onglets | Trois onglets : Comptes, Notifications, Santé |

Menu cible. Principal : Accueil, Positions, Journal, Alertes, Watchlist. Recherche : Signaux, Radar, Options. En bas : Réglages. Sur mobile, les cinq entrées principales dans la barre, le reste sous « Plus ».

Autres constats de parcours :

- Aucun état de chargement ni d'erreur : ni `loading.tsx` ni `error.tsx` sous `app/` ✔. Options attend Yahoo au rendu, Watchlist attend Finnhub jusqu'à 1,5 seconde.
- « Est-ce que ça marche ? » : R sur dix ans (`classement/page.tsx:85-116`), R sur 180 jours (`setups/page.tsx:210-311`), pourcentage net (`labo/page.tsx:191-280`), simulation propre au radar (`radar/page.tsx:322-389`).
- Sans compte IBKR, plusieurs éléments restent vides : tuile de valeur du compte, courbe, bouton Sync désactivé (`components/layout/Header.tsx:42-54`).
- Retours après action inégaux : suppression confirmée pour une exécution ou un compte, immédiate pour une alerte ou un titre ; échec muet des annotations (`components/journal/JournalTable.tsx:145-149`).
- Quatre mécanismes de filtre (état local, liens d'URL, formulaire avec « Appliquer », paramètre qui remplace la page) et aucun tri.
- Impasses : « détail de sync » annoncé mais absent (`positions/page.tsx:48-53`), « Erreur sync » sans cause, modifier un seuil d'alerte oblige à la recréer (`app/api/alerts/[id]/route.ts:13`).

## 4. Interface

- **Couleurs du P&L sur des statuts et des erreurs** ✔ (invariant 7) : « Active » en vert (`components/alerts/AlertsPanel.tsx:84`), états du bouton Sync (`components/layout/SyncButton.tsx:55-57`), canaux (`components/settings/NotificationsPanel.tsx:72-73`), messages d'erreur en rouge (`components/orders/AddOrderButton.tsx:99`, `app/login/page.tsx:37`). Les réglages Connecteurs, Trading et Santé sont conformes et servent de référence. Le badge LIVE est lui-même vert : exception à écrire dans l'invariant, ou à passer en accent.
- **Formats** ✔ : « 187,40 $US », « 187.40 $ » et « 187,4 » pour un même prix selon l'écran ; « +0.42 R » contre « +0,42 R » ; pourcentages et dates idem (`setups/page.tsx:59-60`, `radar/page.tsx:33`, `:207`). Ajouter `formatR`, `formatSignedPct` et `formatDay` à `lib/utils/format.ts` et retirer les `toFixed` d'affichage.
- **Composants manquants** : pastille d'état (cinq versions, de 9 à 11 px), bandeau d'erreur, bouton, sélecteur segmenté (trois versions), champ, modale (deux versions, sans Échap), état vide (une douzaine), variante de `Card` sans marge (environ 25 coquilles écrites à la main), classes de tableau (trois styles), taille compacte de `KpiTile`.
- **Titres** : quatre pages écrivent leur `h1` à la main en `text-2xl` contre `PageTitle` en `text-lg` ailleurs ; trois imbriquent un second `<main>`.
- **Vocabulaire** : règle, stratégie, setup et signal pour la même chose ; win rate, réussite, positifs, % de gagnantes ; broker, courtier, plateforme ; tutoiement et vouvoiement mêlés ; anglais résiduel dans Analytics et le Journal. Un glossaire de six termes suffit.
- **Accessibilité** : annotation du journal inaccessible au clavier (`components/journal/JournalTable.tsx:425-428`), texte atténué à environ 3,2:1 de contraste (`app/globals.css:22`).

## 5. Dette de cohérence technique

- **Moteurs de mesure parallèles**, interdits par `CLAUDE.md` : le radar garde son propre résultat à une heure avec un coût en dur (`lib/radar/patterns.ts:94-101`, `lib/radar/worker.ts:118-145`) ; l'étude des règles calcule des horizons décalés d'une séance par rapport au labo (`lib/rules/study.ts:370-387`).
- **Conventions recopiées** : horloge de séance à quatre endroits (`lib/marketdata/ny-time.ts`, `lib/setups/market-hours.ts:20-31`, `app/api/cron/intraday/route.ts:7-20`, `lib/radar/worker.ts:186-187`), jour UTC redéfini six fois, intervalle de Wilson deux fois, coût de 10 points de base trois fois.
- **Synchronisation** : l'import XML et les ordres manuels réconcilient hors du verrou par compte ; chaque passage réécrit tous les round-trips même sans nouveauté.
- **API** : une ressource d'autrui renvoie 401, 400, 409 ou 403 selon la route ; expression régulière de symbole écrite quatre fois.
- **Couches** : sept pages et l'en-tête appellent Prisma directement ; le nombre de contrats se calcule dans une page (`setups/page.tsx:80-109`).
- **Noms** : « strategy » désigne l'étiquette de journal, l'évaluateur, la clé de règle et la version du radar ; `lib/rules` et `lib/setups` s'importent mutuellement.
- **Lectures sans borne** qui grossiront : snapshots de positions, toutes les exécutions à chaque vue du journal, labo « tout ».

## 6. Travail en cours de Codex (non commité)

- La sous-page « Options ×3 » ajoute un troisième « Laboratoire » et quatre paragraphes d'avertissement ; ses données commencent le 23 décembre et sa validation le 1er juillet 2027. À tenir hors du parcours d'ici là.
- `lib/options/triple.ts` reconstruit le symbole OCC au lieu d'appeler `lib/occ.ts` ; `WATCH` ajoute une quatrième liste de titres.
- `lib/options/triple-store.ts` : date en dur, lecture sans limite, aucune rétention pour `option_quotes`, appels Yahoo hors budget.
- Sept fichiers de test (`test/check-*.py`, `check-databento.mjs`, `check-quote-earnings.mjs`) ne sont lancés par aucune CI ; aucun fichier de dépendances Python.

## 7. Ordre proposé

1. **Corrections** : R1 à R4, R7, R9, puis R5, R6, R11.
2. **Suppression du mort** et remise à jour des docs (section 2, première et troisième parties).
3. **Menu et fusions d'écrans**, après accord sur le menu cible et sur la chaîne IBKR.
4. **Boîte de composants et formats** (section 4).
5. **Dette** : un seul moteur de mesure, une seule fonction de P&L net (R10), budget Yahoo (R8), conventions recopiées.

## Fait depuis (25 décembre 2026, non validé dans git)

- Risques R2, R3 et R4 corrigés (lot A, voir `docs/cadrage-suivi-options-claude.md`).
- Menu : Principal = Accueil, Positions, Journal, Alertes, Watchlist ; Recherche = Signaux, Radar, Options. Recommandations et Classement sont fusionnés en « Signaux » (onglets Signaux et Règles). Le Laboratoire n'a plus d'entrée de menu : il se rejoint depuis Signaux et Radar.
- Radar réduit à trois blocs : tableau de scan, derniers signaux, notifications. Le comparatif simulé, les actualités agrégées (déjà présentes ligne par ligne) et les trois tuiles sont retirés ; les calculs correspondants restent dans `lib/radar` (module de Codex, non touché).
- Accueil : plus de bloc « Recommandations » vide ; le second `<main>` est retiré.
- Analytics devient l'onglet « Performance » du Journal ; les quatre indicateurs en double du Journal sont retirés, avec la lecture de toutes les exécutions qui les alimentait.
- Réglages : onglet Allowlist et carte Trade Republic retirés ; le texte de l'écran de connexion est corrigé.

## Fait le 26 décembre 2026 (non validé dans git)

- R1 : règle d'entrée `next_session_open` dans la mesure commune, utilisée par le scanner pour les signaux « à l'ouverture suivante », inscrits en version 2 ; les lignes existantes ne sont pas recalculées.
- R5 : `notifiedAt` n'est posé qu'après un envoi abouti ; nouvel essai à chaque passage pendant 24 heures.
- R9 : devise du compte sur Positions, dans l'unité des seuils de P&L des alertes et dans leurs messages.
- La chaîne IBKR en direct (section 2, « à trancher ») reprend du service : elle cote les options des plans suivis (lot C).

Reste ouvert : sections 2 (code mort, tables jamais lues), 4 et 5, et les risques R6, R7, R8, R10 et R11.

## Non vérifié

Rendu réel et mobile ; contenu de la base de production ; crontab du NAS ; exécution des scripts Python ; détail des règles de `lib/setups/strategies.ts`, des chandeliers, des indicateurs et du parseur Flex.
