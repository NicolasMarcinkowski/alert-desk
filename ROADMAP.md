# Alert Desk · suivi partagé

Le guide technique reste [CLAUDE.md](CLAUDE.md). Livraison locale et déploiement NAS sont suivis séparément.

| Lot | Responsable | Fichiers | État |
|---|---|---|---|
| 1 · stockage, mesure commune et régime | Claude | marketdata, outcomes | En production |
| 1 · Radar et statistiques | Codex | radar, outcomes/statistics.ts, labo | En production |
| 2 · origines, référence SPY et ingestion | Claude | prisma, outcomes, marketdata, api/admin/backfill-intraday | En production |
| 2 · rejeu v2 et comparaisons | Codex | radar, api/admin/radar-backfill, labo, outcomes/statistics.ts | En production, labo rempli (1 989 signaux rejoués) |
| 2 · santé, CI, isolation et restauration | Claude | ops, api/admin/health, réglages, workflows, scripts | En production |
| 2 · transport Yahoo et chaîne d’options | Claude | marketdata/yahoo-chart.ts, yahoo.ts, options-chain.ts | En production |
| 3 · chandeliers, classement, accueil | Codex | rules/candles.ts, check-candles.mjs, classement, accueil, layout | Relu, fusionné localement |
| 3 · étude des règles et recommandations | Claude | rules (registre, plans, étude, stockage), setups (scanner, rejeu ancré, page), api/admin/rules-study | Livré localement, étudié sur dix ans de données réelles : aucune règle validée |

Décision de Nicolas attendue pour le paper trading, le coach, le briefing IA, la refonte UX, la PWA, les widgets, la heatmap, l’assistant conversationnel et la passerelle IBKR. Flux options et calendrier macro à réévaluer selon les données disponibles.

À trancher aussi : seuil de notification du Radar (le rejeu compte une cinquantaine de signaux par séance), sondage Yahoo du moteur hors séance, prise en compte des demi-séances par les setups et le Radar.

Résultat de l'étude (23 déc. 2026, 21 règles, 20 titres, dix ans) : **aucune règle validée**, 7 en observation, 14 non concluantes. Un premier passage validait le repli sur la moyenne 20 jours ; l'objection de Codex (référence au plan d'exécution différent) a conduit à comparer chaque règle au MÊME plan appliqué un jour quelconque : son avantage tombe à −0,01 R. Ce qui rapportait, c'était le plan et la dérive des titres, pas les conditions de la règle. Aucune figure en chandeliers ne passe ; le harami haussier (255 cas, +0,23 R, non significatif après correction) et la croix dorée sont les observations les plus crédibles. Tant qu'aucune règle n'est validée, l'application ne recommande rien et ne notifie aucun signal de règle. Le protocole, les plans et les seuils sont figés : invariant 9 de CLAUDE.md.

Pistes proposées par Codex pour chercher un avantage réel sans retoucher un seuil : univers élargi à 50–100 titres choisis par un critère fixé d'avance, nouvelles familles de règles (momentum relatif, rotation sectorielle, contraction de volatilité), suivi prospectif daté des règles en observation. À décider par Nicolas.
