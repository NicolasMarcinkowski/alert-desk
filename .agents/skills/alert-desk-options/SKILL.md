---
name: alert-desk-options
description: Analyser les scénarios options d’Alert Desk, contrôler une chaîne, comparer un call ou put et un spread, expliquer les risques et distinguer objectifs du sous-jacent et prime du contrat.
---

# Analyser une idée sur options

Consulter [le guide commun](../../../CLAUDE.md) pour les invariants et le périmètre des moteurs.

Partir du scénario et de son horizon. Distinguer une analyse de prix de l’action, une projection de prime avant échéance et un résultat à l’expiration. Consulter `src/lib/marketdata/options-chain.ts`, `src/lib/options/analysis.ts`, `src/lib/options/black-scholes.ts` et la page Options. Vérifier séparément les modules IV Rank et snapshots si présents localement.

1. Dater le spot et les deux côtés de chaque option. Citer la chaîne et son horodatage, la devise, l’expiration, le multiplicateur effectif, les strikes, le style, les bid/ask, volume, intérêt ouvert et volatilité implicite disponibles. Vérifier les résultats d’entreprise et événements de marché avant toute projection actuelle. Si une cotation manque, utiliser un scénario explicitement hypothétique.
2. Relier le choix d’échéance à la durée du signal. Une simulation intrajournalière à une heure ne valide ni une position de week-end ni la vente de prime. Décrire le risque de gap, de baisse d’IV et de perte de valeur temps. Une option peut perdre malgré une direction correcte.
3. Pour un spread vertical débiteur à échéance identique et même livrable, calculer le débit prudent avec ask acheté moins bid vendu. Distinguer le milieu de fourchette d’un prix exécuté. Si le débit est négatif ou supérieur à la largeur, rechercher une donnée incohérente. Inclure frais, change et quantité si connus.
4. Présenter un cas défavorable, central et favorable. À l’échéance, le gain plafond brut vaut (largeur − débit) × multiplicateur × quantité. La perte théorique des deux jambes conservées ensemble vaut le débit total. Pour un call spread haussier, le point mort vaut strike bas + débit. Pour un put spread baissier, strike haut − débit. Indiquer l’assignation anticipée, le risque de jambe isolée et l’incertitude près du strike à l’expiration.
5. Les conventions GEX du dépôt supposent des signes dealer par type de contrat. L’intérêt ouvert de fin de journée ne révèle ni le sens des transactions ni l’identité des intervenants. Distinguer estimation, observation et inconnue. Signaler si la chaîne est trop ancienne ou trop large pour une comparaison exploitable.

## Cas de contrôle arithmétique

Spread hypothétique de calls 200/210, débit 5,10 USD et multiplicateur 100. À expiration, hors frais et change, perte maximale 510 USD, point mort 205,10 USD, résultat à 208 USD de +290 USD et plafond de +490 USD. Ce calcul ne prédit aucune prime du lundi. Vérifier les caractéristiques réelles du contrat avant de transposer cet exemple. Pour les mécanismes, consulter la [fiche OIC](https://www.optionseducation.org/strategies/all-strategies/bull-call-spread-debit-call-spread).
