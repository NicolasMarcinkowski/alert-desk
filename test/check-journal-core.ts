/* Lecteur des relevés IBKR (Flex) et prix de revient moyen des ordres manuels.
 * Ces modules dépendent de paquets installés (fast-xml-parser, Decimal de
 * Prisma) : ce contrôle tourne dans l'étape « dépendances installées » du job
 * `checks`, pas dans la boucle des contrôles sans dépendance.
 * node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-journal-core.ts */
import { readFileSync } from "node:fs";
import { parseFlexXml } from "../src/lib/flex/parser.ts";
import { parseFlexDateTime } from "../src/lib/flex/time.ts";
import { nextAvgCost } from "../src/lib/sync/avg-cost.ts";
import { Prisma } from "../src/generated/prisma/client.ts";

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failures++;
    console.error(`FAIL ${label}:\n  got  ${g}\n  want ${w}`);
  } else {
    console.log(`ok   ${label}`);
  }
}
const iso = (d: Date | undefined) => d?.toISOString();
const NY = "America/New_York";

// ── Relevé Activity d'exemple ────────────────────────────────
const [activity] = parseFlexXml(readFileSync("test/fixtures/activity-flex-sample.xml", "utf8"));
check("un relevé, compte et fenêtre", [activity.accountId, activity.fromDate, activity.toDate], ["U7654321", "2026-06-27", "2026-07-02"]);
check("quatre exécutions, quantités en valeur absolue", activity.trades.map((t) => [t.instrument.symbol.trim(), t.buySell, t.quantity, t.price]), [
  ["AAPL", "BUY", "10", "190.50"],
  ["AAPL", "SELL", "10", "195.20"],
  ["AAPL  260708C00190000", "BUY", "2", "3.20"],
  ["MSFT", "BUY", "5", "445.10"],
]);
check("heure de New York (été, UTC−4) convertie en UTC", iso(activity.trades[0].tradeTimeUtc), "2026-06-25T14:30:15.000Z");
const option = activity.trades[2].instrument;
check("option : type, prix d'exercice, échéance, multiplicateur, sous-jacent", [option.assetCategory, option.putCall, option.strike, option.expiry, option.multiplier, option.underlyingSymbol], ["OPT", "CALL", "190", "2026-07-08", "100", "AAPL"]);
check("P&L FIFO d'IBKR conservé tel quel", activity.trades[1].fifoPnlRealized, "47.00");
check("identifiants d'exécution et frais", [activity.trades[0].ibExecId, activity.trades[0].commission, activity.trades[0].fxRateToBase], ["0000e0d5.11111111.01.01", "-1.00", "0.92"]);
check("positions, trésorerie, opérations sur titres", [activity.openPositions.length, activity.cashTransactions.length, activity.corporateActions.length, activity.depositsWithdrawals], [2, 1, 0, "0"]);

// ── Second dialecte (Trade Confirms), annulations, lignes par lot ─
const confirms = parseFlexXml(`<FlexQueryResponse queryName="TC" type="TCF"><FlexStatements count="1">
<FlexStatement accountId="U1" fromDate="2026-12-29" toDate="2026-12-29">
<TradeConfirms>
<TradeConfirm accountId="U1" symbol="NVDA" conid="4815747" assetCategory="STK" currency="USD" buySell="BUY" quantity="3" price="137.25" commission="-0.35" commissionCurrency="USD" tradeDate="20261229" dateTime="20261229;100501" settleDate="20261230" code="O" execID="E1" orderID="O1" tradeID="T1"/>
<TradeConfirm accountId="U1" symbol="NVDA" conid="4815747" assetCategory="STK" currency="USD" buySell="BUY (Ca.)" quantity="-3" price="137.25" tradeDate="20261229" dateTime="20261229;100502" execID="E1C"/>
<TradeConfirm accountId="U1" symbol="NVDA" conid="4815747" assetCategory="STK" currency="USD" buySell="SELL" quantity="-3" price="138" tradeDate="20261229" execID="E2"/>
</TradeConfirms>
<OpenPositions><OpenPosition levelOfDetail="LOT" symbol="NVDA" conid="4815747" assetCategory="STK" currency="USD" position="3" markPrice="138"/></OpenPositions>
</FlexStatement></FlexStatements></FlexQueryResponse>`)[0];
check("Trade Confirms : champs de l'autre dialecte", confirms.trades.map((t) => [t.buySell, t.quantity, t.price, t.commission, t.settleDate, t.openCloseCode, t.ibExecId, t.ibOrderId, t.transactionId])[0], ["BUY", "3", "137.25", "-0.35", "2026-12-30", "O", "E1", "O1", "T1"]);
check("ligne d'annulation « (Ca.) » ignorée", confirms.trades.map((t) => t.ibExecId), ["E1", "E2"]);
check("hiver (UTC−5)", iso(confirms.trades[0].tradeTimeUtc), "2026-12-29T15:05:01.000Z");
check("sans heure : midi à New York", iso(confirms.trades[1].tradeTimeUtc), "2026-12-29T17:00:00.000Z");
check("ligne par lot des positions ignorée", confirms.openPositions.length, 0);

// ── Dates et heures Flex ─────────────────────────────────────
check("formats : « ; », « , », espace, ISO", [
  iso(parseFlexDateTime("20260625;103015", NY)),
  iso(parseFlexDateTime("20260625,103015", NY)),
  iso(parseFlexDateTime("20260625 103015", NY)),
  iso(parseFlexDateTime("2026-06-25;10:30:15", NY)),
], Array(4).fill("2026-06-25T14:30:15.000Z"));
check("jour du changement d'heure (8 mars 2026) : 10 h déjà en heure d'été", iso(parseFlexDateTime("20260308;100000", NY)), "2026-03-08T14:00:00.000Z");
check("date illisible", parseFlexDateTime("25/06/2026", NY), undefined);
check("relevé sans FlexQueryResponse : refusé", (() => { try { parseFlexXml("<Autre/>"); return "accepté"; } catch { return "refusé"; } })(), "refusé");

// ── Prix de revient moyen des ordres manuels ─────────────────
const D = (v: number) => new Prisma.Decimal(v);
const avg = (before: number, cost: number, signed: number, price: number) => nextAvgCost(D(before), D(cost), D(signed), D(price)).toString();
check("première entrée : le prix", avg(0, 0, 10, 100), "100");
check("renforcement : moyenne pondérée (10 à 100 + 5 à 130)", avg(10, 100, 5, 130), "110");
check("allègement : le prix de revient ne bouge pas", avg(15, 110, -5, 150), "110");
check("sortie complète : zéro", avg(10, 110, -10, 150), "0");
check("retournement : le prix du fill qui ouvre le nouveau sens", avg(10, 110, -15, 150), "150");
check("vente à découvert renforcée", avg(-10, 50, -10, 40), "45");

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nRelevés IBKR et prix de revient : tous les contrôles passent.");
