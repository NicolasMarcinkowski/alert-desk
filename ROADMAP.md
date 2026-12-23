# Alert Desk · suivi partagé

Le guide technique reste [CLAUDE.md](CLAUDE.md). Livraison locale et déploiement NAS sont suivis séparément.

| Lot | Responsable | Fichiers | État |
|---|---|---|---|
| 1 · stockage, mesure commune et régime | Claude | marketdata, outcomes | Livré localement |
| 1 · Radar et statistiques | Codex | radar, outcomes/statistics.ts, labo | Livré localement |
| 2 · origines, référence SPY et ingestion | Claude | prisma, outcomes, marketdata, api/admin/backfill-intraday | Livré localement |
| 2 · rejeu v2 et comparaisons | Codex | radar, api/admin/radar-backfill, labo, outcomes/statistics.ts | Relu, fusionné localement, rejoué sur données réelles |
| 2 · santé, CI, isolation et restauration | Claude | ops, api/admin/health, réglages, workflows, scripts | Livré localement |
| 2 · transport Yahoo et chaîne d’options | Claude | marketdata/yahoo-chart.ts, yahoo.ts, options-chain.ts | Livré localement (correctif de production : à pousser) |
| 3 · chandeliers et recommandations | Codex | rules/candles.ts, check-candles.mjs, classement, accueil, layout | En revue |

Décision de Nicolas attendue pour le paper trading, le coach, le briefing IA, la refonte UX, la PWA, les widgets, la heatmap, l’assistant conversationnel et la passerelle IBKR. Flux options et calendrier macro à réévaluer selon les données disponibles.

À trancher aussi : seuil de notification du Radar (le rejeu compte une cinquantaine de signaux par séance), sondage Yahoo du moteur hors séance, prise en compte des demi-séances par les setups et le Radar.
