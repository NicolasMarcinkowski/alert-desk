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
| 3 · étude des règles et recommandations | Claude | rules (registre, plans, étude, stockage), setups (scanner, rejeu ancré, page), api/admin/rules-study | Livré localement, étudié sur dix ans de données réelles |

Décision de Nicolas attendue pour le paper trading, le coach, le briefing IA, la refonte UX, la PWA, les widgets, la heatmap, l’assistant conversationnel et la passerelle IBKR. Flux options et calendrier macro à réévaluer selon les données disponibles.

À trancher aussi : seuil de notification du Radar (le rejeu compte une cinquantaine de signaux par séance), sondage Yahoo du moteur hors séance, prise en compte des demi-séances par les setups et le Radar.

Résultat de la première étude (23 déc. 2026, 21 règles, 20 titres, dix ans) : une seule règle validée, le repli sur la moyenne 20 jours. Aucune figure en chandeliers ne passe ; le harami haussier et la croix dorée restent en observation. Le protocole, les plans et les seuils sont figés : voir l'invariant 9 de CLAUDE.md.
