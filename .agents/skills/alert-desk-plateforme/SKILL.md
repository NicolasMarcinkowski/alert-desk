---
name: alert-desk-plateforme
description: Expliquer Alert Desk en français, retrouver la provenance des chiffres et diagnostiquer les écrans, les connecteurs IBKR, les alertes et les synchronisations. Utiliser aussi pour présenter les changements déjà livrés.
---

# Expliquer Alert Desk

Consulter [le guide commun](../../../CLAUDE.md) pour les invariants et le périmètre des moteurs.

Partir du besoin concret et de l’écran. Lire les fichiers depuis la racine du dépôt. Pour une question sur la production, comparer le code de travail, le SHA publié et le dernier déploiement vérifié. Consulter `git status -sb` et `git log -8 --oneline`. Les fichiers non suivis et les services optionnels exigent une vérification distincte.

## Parcours et sources

| Besoin | Écran et fichiers à examiner | Point à vérifier |
|---|---|---|
| Accès | `/login`, `src/lib/auth.ts`, `src/proxy.ts` | Google, session, liste ALLOWED_EMAILS, même nom de domaine HTTPS et callback Google. Un cookie présent ne prouve pas une session valide. |
| Accueil | `src/app/(app)/page.tsx`, `src/components/dashboard/`, `src/components/plans/` | Quatre sections numérotées : portefeuille, plans suivis, brief du matin, alertes récentes ; au-dessus, les recommandations de getRecommendations() (quatre cartes maximum) seulement s'il y en a une en cours. L'en-tête porte le bandeau de séance (`src/components/layout/SessionTape.tsx`). Vérifier le sens et distinguer un signal du suivi actif. |
| Portefeuille | `/positions`, `/journal` (onglets Trades et Performance, `src/lib/db/analytics.ts`), `src/lib/db/queries.ts`, `src/lib/sync/` | Distinguer exécution, position, aller-retour reconstitué, frais, devise et instant du relevé. La saisie manuelle et les annotations doivent être sauvegardées. Les plans suivis (`src/lib/plans/`) s'affichent sur l'accueil : options déclarées achetées sur une idée, sorties surveillées sur le cours du sous-jacent, rattachement au trade importé, aucun ordre passé ; le résultat se lit dans le journal. Avant de déclarer, la fenêtre « Avant d'acheter » donne les chiffres de l'ordre à l'échéance et contrôle les règles de risque de l'utilisateur (Réglages › Trading), sans jamais bloquer. Un brief du matin part à 8 h 45, heure de New York (Réglages › Notifications). |
| Surveillance | `/watchlist`, `/alertes`, `src/lib/engine/`, `src/app/api/stream/route.ts` | Suivre abonnement, cache, évaluation, réarmement, diffusion SSE filtrée par utilisateur puis livraison. Le proxy doit laisser passer le flux sans mise en tampon. |
| Analyse | `/options`, `/radar`, `src/lib/options/`, `src/lib/radar/` | Distinguer la chaîne d’options, le scanner de bougies et les notifications optatives du radar. |
| Préférences | `/reglages?tab=connecteurs`, `/reglages?tab=notifs` | Canaux Telegram et Discord activés individuellement. Les cases du Radar sont une seconde préférence. Discord : un salon par défaut (le webhook d’origine) et des salons dédiés ; chaque type de message (alertes personnelles et plans, brief, signaux, idées IA, opportunités, radar) va au salon par défaut, à un salon dédié ou nulle part. Un salon en panne ne redirige jamais vers un autre ; les adresses ne sont jamais réaffichées. Règles dans `src/lib/notify/routing.ts`. |
| Travaux locaux | `src/app/(app)/setups/`, `src/lib/setups/` si présents | Vérifier les fichiers suivis et les migrations avant d’annoncer la disponibilité de Setups ou du capital utilisateur. |

## Distinguer les quatre flux

1. **Flex Web Service** importe les relevés. Suivre `src/components/settings/ConnectorsPanel.tsx` → `src/app/api/accounts/test-credentials/route.ts` → `src/lib/flex/client.ts` → `src/lib/flex/parser.ts` → `src/lib/sync/orchestrator.ts`. Un seul ID suffit au test. Le numéro de demande Activity et celui des confirmations sont distincts. La clé est le jeton Flex. Un test valide SendRequest uniquement. Vérifier ensuite GetStatement, le compte, les lignes importées et les dates.
2. **IB Gateway** est facultatif. `infra/ibkr/feed.py` produit les clôtures de 5 secondes SPY/QQQ en séance régulière et les cotations en direct des contrats d’options des plans suivis du titulaire (liste écrite par l’app dans `/wanted/options.json`). `/api/market/ibkr` réserve l’accès à IBKR_OWNER_EMAIL et écarte les données de plus de 25 secondes ; `/api/plans/quotes` fait de même pour les primes, lues par `src/lib/plans/real-quotes*.ts` et périmées après 60 secondes. Ce flux ne couvre pas automatiquement les positions ou le radar.
3. **Moteur de cours** dans `src/lib/engine/runtime.ts`. Finnhub si disponible, Yahoo en complément. Vérifier le fournisseur et le retard de la cotation concernée avant de la qualifier de temps réel.
4. **Radar** démarré par `src/instrumentation.ts`. Historique Yahoo, titres Finnhub et commentaire OpenAI optionnel. Le portefeuille personnel ne sert pas au calcul du score.

## Diagnostic Flex

Dans le portail, ouvrir Performance & Rapports → Flex Queries. Le bouton d’information du modèle affiche le numéro de demande. Dans Flex Web Service Configuration, le propriétaire saisit son jeton directement dans le formulaire sécurisé. Exclure les secrets, les paramètres d’URL et les relevés bruts des comptes rendus.

Pour Activity, vérifier XML, dates yyyyMMdd, heure HHmmss, séparateur point-virgule et fenêtre glissante d’au moins cinq jours (trente conseillés : l’import est idempotent et supporte ainsi plusieurs nuits manquées ; 365 une fois, pour charger l’historique). Un intervalle qu’aucun relevé n’a couvert s’affiche en bandeau dans le Journal : ses trades manquent tant qu’un relevé plus large n’est pas importé. Un trade dont la position existait avant le premier relevé s’affiche « ouvert avant le … ». Contrôler les sections Transactions au niveau Exécution, Positions ouvertes au niveau Récapitulatif, Rapport cash par devise, Transactions cash détaillées, Opérations sur titres, NAV en devise de base, Modification de la NAV. Vérifier notamment conid, symbol, fifoPnlRealized, transactionID et reportDate selon la section. Pour les confirmations intrajournalières, utiliser un modèle distinct sur la journée.

Distinguer erreur HTTP locale, refus du fournisseur et erreur métier XML. Lire le statut du POST et le détail du rapport séparément. Le code HTTP 403 reçu en amont en décembre 2026 a disparu avec les en-têtes standard de fetch. Reproduire avant de généraliser. Un tableau vide après succès exige un contrôle de période, des identifiants de compte et des champs parsés.

## Historique vérifiable

Voir [les livraisons repères](references/livraisons.md) pour raconter ce qui a changé. Donner un résultat observable et la prochaine vérification utile. Éviter les annonces de mise en service fondées uniquement sur le dépôt.

L’onglet Idées IA (`/setups?tab=idees`, `src/lib/ideas/`) liste les idées d’entrée proposées chaque matin par Claude et par Codex (mode API, ou lanceur sur abonnement `infra/ai-runner/`) et contrôlées par l’application : toujours « à l’essai », jamais des recommandations, résultats dans le Laboratoire (source Idées IA). Le même onglet et Réglages › Santé donnent l’état de chaque fournisseur avant même un premier passage : voie d’appel (abonnement ou clé d’API), dernier signe de vie du lanceur, dernier passage, geste utile ; « aucune analyse effectuée » y est distinct de « aucune idée retenue ». L’onglet Règles de la page Signaux (`/setups?tab=regles`, ancien écran Classement) lit getRuleStudies(). Les études validées apparaissent en tête. L’accueil présente les niveaux figés au signal et sa preuve historique quand une recommandation est en cours, sinon il s’ouvre sur le portefeuille. Le menu (`src/components/layout/nav-links.ts`) range l’usage quotidien dans Principal (Accueil, Positions, Journal, Alertes, Watchlist) et les outils d’étude dans Recherche (Signaux, Opportunités, Radar, Options) ; sur mobile, Recherche et Réglages sont sous Plus. Le Laboratoire (`/labo`) n’a plus d’entrée de menu : on y arrive depuis Signaux, Radar et Opportunités.

Pour /opportunites, consulter docs/opportunites.md et src/lib/opportunities/. Vérifier FINNHUB_API_KEY, les places WebSocket libres, les transactions de moins de cinq secondes, la couverture de l’ouverture et les préférences individuelles (fiche privée, consentement IA distinct pour cette fiche, cassures sur Telegram ou Discord indépendantes du Radar). Les alertes personnelles restent privées et leur seuil ne sort jamais dans un message commun. Pour un message non reçu, lire les issues d’envoi sur la page (accepté, refusé, limité, injoignable, issue inconnue, canal non configuré) : l’acceptation par le service ne prouve pas la réception, et une issue inconnue n’est jamais renvoyée. Telegram attend le contrôle de la cassure à une minute et le filtre local. Le relevé des actualités reste lisible en mode local. L’IA facultative exige OPPORTUNITIES_AI_MODE explicite, OPPORTUNITIES_OPENAI_KEY et les plafonds quotidien et mensuel. Elle ne décide d’aucune livraison.
