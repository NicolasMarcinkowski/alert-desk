/* Contrôle du portefeuille simulé des idées IA : tri des décisions, choix du
 * contrat, achat au prix vendeur, revente au prix acheteur, délai des
 * cotations, sorties automatiques, comptes. Valeurs calculées à la main. */
import {
  canFill,
  closeFill,
  equityCents,
  exitReason,
  expirySettlement,
  feeCents,
  isBankrupt,
  openFill,
  pickExpiry,
  pickLeg,
} from "../../src/lib/paper/execution.ts";
import { levelAlreadyReached, PAPER_RULES, PAPER_VERSION, validateDecision, type ProposedOpen } from "../../src/lib/paper/rules.ts";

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

// ── Tri de la décision du modèle ──
const ctx = {
  today: "2026-12-28", // lundi
  lastClose: new Map([["NVDA", 150], ["SPY", 740], ["AMD", 120], ["MSFT", 480], ["AAPL", 250], ["TSLA", 400]]),
  positions: [{ ref: "#P-1A2B3C4", fillId: "fill-spy", symbol: "SPY" }],
  pendingSymbols: new Set(["AMD"]),
  closingFillIds: new Set<string>(),
};
const open = (patch: Partial<ProposedOpen> = {}): ProposedOpen => ({
  symbol: "NVDA", right: "CALL", expiryDays: 14, moneyness: "OTM1", contracts: 1,
  stopSpot: 144, targetSpot: 160, exitDays: 5, reason: "cassure du plus haut", ...patch,
});
const reasons = (opens: ProposedOpen[], closes: { position: string; reason: string }[] = []) =>
  validateDecision(opens, closes, ctx).rejected.map((r) => r.reason);

{
  const d = validateDecision([open()], [], ctx);
  check("ouverture valide retenue", d.opens.length, 1);
  // 5 séances, celle de l'achat comprise : lun. 28, mar. 29, mer. 30, jeu. 31, ven. 1er
  check("date limite = dernière séance de détention", d.opens[0].exitBy, "2027-01-01");
  check("une seule séance : sortie le jour même", validateDecision([open({ exitDays: 1 })], [], ctx).opens[0].exitBy, "2026-12-28");
}
check("symbole en minuscules accepté", validateDecision([open({ symbol: " nvda " })], [], ctx).opens[0].symbol, "NVDA");
check("titre hors liste", reasons([open({ symbol: "GME" })]), ["titre hors de la liste suivie"]);
check("call : stop au-dessus du cours", reasons([open({ stopSpot: 151 })]), ["stop et objectif du mauvais côté de la dernière clôture"]);
check("call : objectif sous le cours", reasons([open({ targetSpot: 149 })]), ["stop et objectif du mauvais côté de la dernière clôture"]);
check("put : niveaux inversés acceptés", validateDecision([open({ right: "PUT", stopSpot: 156, targetSpot: 140 })], [], ctx).opens.length, 1);
check("put : niveaux d'un call refusés", reasons([open({ right: "PUT" })]), ["stop et objectif du mauvais côté de la dernière clôture"]);
check("contrats : 0, 11 et 1,5 refusés", reasons([open({ contracts: 0 }), open({ contracts: 11 }), open({ contracts: 1.5 })]), Array(3).fill("nombre de contrats hors de 1 à 10"));
check("échéance : 0 et 61 jours refusés", reasons([open({ expiryDays: 0 }), open({ expiryDays: 61 })]), Array(2).fill("échéance hors de 1 à 60 jours"));
check("durée : 31 séances refusées", reasons([open({ exitDays: 31 })]), ["durée hors de 1 à 30 séances"]);
check("titre déjà en position", reasons([open({ symbol: "SPY", stopSpot: 730, targetSpot: 760 })]), ["une position ou un ordre existe déjà sur ce titre"]);
check("titre déjà en attente d'achat", reasons([open({ symbol: "AMD", stopSpot: 115, targetSpot: 130 })]), ["une position ou un ordre existe déjà sur ce titre"]);
check("deux ordres sur le même titre : le second refusé", reasons([open(), open({ contracts: 2 })]), ["une position ou un ordre existe déjà sur ce titre"]);
check(
  "quatrième ouverture du jour refusée",
  reasons([open(), open({ symbol: "MSFT", stopSpot: 470, targetSpot: 500 }), open({ symbol: "AAPL", stopSpot: 240, targetSpot: 265 }), open({ symbol: "TSLA", stopSpot: 380, targetSpot: 430 })]),
  ["au plus 3 ouvertures par jour"]
);
check("motif coupé à 240 caractères", validateDecision([open({ reason: "x".repeat(500) })], [], ctx).opens[0].reason.length, PAPER_RULES.maxReasonLength);
{
  const d = validateDecision([], [{ position: " p-1a2b3c4 ", reason: "objectif proche" }, { position: "#P-1A2B3C4", reason: "encore" }, { position: "#P-9999999", reason: "?" }], ctx);
  check("clôture retenue (repère recopié sans # ni casse)", d.closes, [{ fillId: "fill-spy", symbol: "SPY", reason: "objectif proche" }]);
  check("clôture en double et repère inconnu", d.rejected.map((r) => r.reason), ["clôture déjà demandée", "repère de position inconnu ou position déjà soldée"]);
}
// Repère stable : l'ancien numéro d'ordre « P1 » ne désigne plus rien. Une position
// réglée entre la consigne et la réponse ne décale pas la cible d'une clôture.
check("ancien repère « P1 » écarté", validateDecision([], [{ position: "P1", reason: "x" }], ctx).rejected.map((r) => r.reason), ["repère de position inconnu ou position déjà soldée"]);
{
  const shown = [{ ref: "#P-AAAAAAA", fillId: "fill-amd", symbol: "AMD" }, { ref: "#P-BBBBBBB", fillId: "fill-nvda", symbol: "NVDA" }];
  // AMD réglée à l'échéance avant le dépôt : il ne reste que NVDA, qui garde son repère
  const after = { ...ctx, positions: [shown[1]] };
  check("clôture de NVDA après règlement d'AMD : toujours NVDA", validateDecision([], [{ position: "#P-BBBBBBB", reason: "x" }], after).closes.map((c) => c.symbol), ["NVDA"]);
  check("clôture d'AMD déjà réglée : écartée, jamais reportée sur NVDA", validateDecision([], [{ position: "#P-AAAAAAA", reason: "x" }], after).closes, []);
}
check("clôture déjà en attente", validateDecision([], [{ position: "#P-1A2B3C4", reason: "x" }], { ...ctx, closingFillIds: new Set(["fill-spy"]) }).rejected.map((r) => r.reason), ["clôture déjà demandée"]);
// Clôturer ne libère pas le titre le jour même : la revente n'est pas encore faite
check("clôture puis rachat le même jour refusé", reasons([open({ symbol: "SPY", stopSpot: 730, targetSpot: 760 })], [{ position: "#P-1A2B3C4", reason: "x" }]), ["une position ou un ordre existe déjà sur ce titre"]);

// ── Achat : niveau de sortie déjà atteint à l'heure de la cotation (v2) ──
check("version des règles d'exécution", PAPER_VERSION, 2);
// Défaut constaté : CALL, objectif +1 % (151,50 sur une clôture à 150), ouverture à +1,5 % (152,25)
check("call : objectif déjà dépassé à l'achat", levelAlreadyReached("CALL", 152.25, 144, 151.5), "TARGET");
check("call : objectif touché exactement", levelAlreadyReached("CALL", 151.5, 144, 151.5), "TARGET");
check("call : stop déjà cassé à l'achat", levelAlreadyReached("CALL", 143.9, 144, 160), "STOP");
check("call : stop touché exactement", levelAlreadyReached("CALL", 144, 144, 160), "STOP");
check("call : entre les deux, achat possible", levelAlreadyReached("CALL", 151.9, 144, 160), null);
check("put : objectif déjà atteint", levelAlreadyReached("PUT", 139, 156, 140), "TARGET");
check("put : stop déjà dépassé", levelAlreadyReached("PUT", 156.5, 156, 140), "STOP");
check("put : entre les deux", levelAlreadyReached("PUT", 150, 156, 140), null);
check("cours illisible : rien n'est conclu", [levelAlreadyReached("CALL", 0, 144, 160), levelAlreadyReached("CALL", NaN, 144, 160)], [null, null]);

// ── Choix de l'échéance et du contrat ──
const at = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
const expirations = [at("2027-01-15"), at("2027-01-01"), at("2027-01-08")];
check("échéance à 1 jour au moins : la plus proche", pickExpiry(expirations, "2026-12-28", 1), at("2027-01-01"));
check("échéance à 4 jours au moins : pile 4 jours", pickExpiry(expirations, "2026-12-28", 4), at("2027-01-01"));
check("échéance à 5 jours au moins : la suivante", pickExpiry(expirations, "2026-12-28", 5), at("2027-01-08"));
check("aucune échéance assez lointaine", pickExpiry(expirations, "2026-12-28", 30), null);
const legs = [140, 145, 150, 155, 160].map((strike) => ({ contract: `C${strike}`, strike, bid: 1, ask: 1.1 }));
const strike = (spot: number, right: "CALL" | "PUT", m: "ITM1" | "ATM" | "OTM1" | "OTM2") => pickLeg(legs, spot, right, m)?.strike ?? null;
check("à la monnaie : prix d'exercice le plus proche", strike(151.9, "CALL", "ATM"), 150);
check("égalité de distance : le plus bas", strike(152.5, "CALL", "ATM"), 150);
check("call hors de la monnaie : au-dessus", [strike(151.9, "CALL", "OTM1"), strike(151.9, "CALL", "OTM2")], [155, 160]);
check("call dans la monnaie : en dessous", strike(151.9, "CALL", "ITM1"), 145);
check("put hors de la monnaie : en dessous", [strike(151.9, "PUT", "OTM1"), strike(151.9, "PUT", "OTM2")], [145, 140]);
check("put dans la monnaie : au-dessus", strike(151.9, "PUT", "ITM1"), 155);
check("rang hors de la chaîne", strike(158, "CALL", "OTM2"), null);
check("contrats ajustés écartés", pickLeg([{ strike: 150, bid: 1, ask: 1.1 }], 150, "CALL", "ATM"), null);

// ── Frais, achat, revente, échéance ──
check("frais : 1 $ au minimum, puis 0,65 $ par contrat", [feeCents(1), feeCents(2), feeCents(10)], [100, 130, 650]);
// 2 contrats à 3,20 : 2 × 320 × 100 + 130 = 64 130 cents
check("achat au prix vendeur", openFill({ bid: 3.0, ask: 3.2, contracts: 2, cashCents: 100_000 }), { ok: true, contracts: 2, priceCents: 320, feesCents: 130, cashDeltaCents: -64_130 });
// 500 $ : deux contrats coûtent 641,30 $, un seul 321,00 $
check("trésorerie courte : nombre réduit", openFill({ bid: 3.0, ask: 3.2, contracts: 2, cashCents: 50_000 }), { ok: true, contracts: 1, priceCents: 320, feesCents: 100, cashDeltaCents: -32_100 });
check("trésorerie pile suffisante", openFill({ bid: 3.0, ask: 3.2, contracts: 1, cashCents: 32_100 }).ok, true);
check("un cent de moins : pas d'achat", openFill({ bid: 3.0, ask: 3.2, contracts: 1, cashCents: 32_099 }), { ok: false, reason: "trésorerie insuffisante pour un seul contrat", retry: false });
check("pas de prix acheteur : on réessaiera", openFill({ bid: null, ask: 3.2, contracts: 1, cashCents: 100_000 }), { ok: false, reason: "pas de cotation à deux prix", retry: true });
check("cotation croisée : on réessaiera", openFill({ bid: 3.2, ask: 3.2, contracts: 1, cashCents: 100_000 }), { ok: false, reason: "pas de cotation à deux prix", retry: true });
// 1,00 / 2,00 : fourchette de 1,00 pour un milieu de 1,50, soit 67 %
check("fourchette de 67 % : pas d'achat", openFill({ bid: 1, ask: 2, contracts: 1, cashCents: 100_000 }), { ok: false, reason: "fourchette trop large pour un achat réaliste", retry: true });
// 1,20 / 2,00 : 0,80 pour un milieu de 1,60, soit 50 % pile → accepté
check("fourchette de 50 % pile : achat", openFill({ bid: 1.2, ask: 2, contracts: 1, cashCents: 100_000 }).ok, true);
// 2 contrats revendus 4,10 : 2 × 410 × 100 − 130 = 81 870 cents
check("revente au prix acheteur", closeFill({ bid: 4.1, contracts: 2 }), { ok: true, priceCents: 410, feesCents: 130, cashDeltaCents: 81_870 });
check("revente à 0,01 : les frais mangent tout", closeFill({ bid: 0.01, contracts: 1 }), { ok: true, priceCents: 1, feesCents: 100, cashDeltaCents: 0 });
check("aucun acheteur : pas de revente", closeFill({ bid: null, contracts: 1 }), { ok: false, reason: "aucun acheteur coté" });
// Call 150, titre à 153,27 : 3,27 × 100 × 2 = 654 $
check("échéance : valeur intrinsèque d'un call", expirySettlement({ right: "CALL", strike: 150, spot: 153.27, contracts: 2 }), { priceCents: 327, cashDeltaCents: 65_400 });
check("échéance : put hors de la monnaie = zéro", expirySettlement({ right: "PUT", strike: 150, spot: 153, contracts: 2 }), { priceCents: 0, cashDeltaCents: 0 });
check("échéance : put dans la monnaie", expirySettlement({ right: "PUT", strike: 150, spot: 148.5, contracts: 1 }), { priceCents: 150, cashDeltaCents: 15_000 });

// ── Délai des cotations : le prix doit être postérieur à la décision ──
const session = { weekday: true, openMinute: 570, closeMinute: 960 };
check("décision de la veille : 9 h 49 trop tôt, 9 h 50 bon", [canFill({ ...session, nowMinute: 589, decidedMinute: null }), canFill({ ...session, nowMinute: 590, decidedMinute: null })], [false, true]);
check("décision avant l'ouverture : même règle", canFill({ ...session, nowMinute: 590, decidedMinute: 500 }), true);
check("décision à 11 h 40 : exécution à partir de 12 h", [canFill({ ...session, nowMinute: 719, decidedMinute: 700 }), canFill({ ...session, nowMinute: 720, decidedMinute: 700 })], [false, true]);
check("séance close : plus d'exécution", canFill({ ...session, nowMinute: 960, decidedMinute: null }), false);
check("demi-séance : close à 13 h", canFill({ ...session, closeMinute: 780, nowMinute: 780, decidedMinute: null }), false);
check("week-end", canFill({ ...session, weekday: false, nowMinute: 700, decidedMinute: null }), false);

// ── Sorties automatiques ──
const call = { right: "CALL" as const, stopSpot: 144, targetSpot: 160, exitBy: "2027-01-04", expiry: "2027-01-15" };
const put = { right: "PUT" as const, stopSpot: 156, targetSpot: 140, exitBy: "2027-01-04", expiry: "2027-01-15" };
const at2 = (spot: number | null, today = "2026-12-29", nowMinute = 700) => ({ spot, today, nowMinute, closeMinute: 960 });
check("call : stop touché ou franchi", [exitReason(call, at2(144)), exitReason(call, at2(143.9))], ["STOP", "STOP"]);
check("call : objectif atteint", exitReason(call, at2(160)), "TARGET");
check("call : entre les deux, rien", exitReason(call, at2(150)), null);
check("put : stop au-dessus, objectif en dessous", [exitReason(put, at2(156)), exitReason(put, at2(140)), exitReason(put, at2(150))], ["STOP", "TARGET", null]);
check("date limite : seulement dans la dernière demi-heure", [exitReason(call, at2(150, "2027-01-04", 929)), exitReason(call, at2(150, "2027-01-04", 930))], [null, "DATE"]);
check("date limite dépassée : à tout moment", exitReason(call, at2(150, "2027-01-05", 600)), "DATE");
check("jour d'échéance : dernière demi-heure", [exitReason(call, at2(150, "2027-01-15", 929)), exitReason(call, at2(150, "2027-01-15", 930))], ["DATE", "EXPIRY"]);
check("échéance dépassée", exitReason(call, at2(null, "2027-01-16", 600)), "EXPIRY");
check("sans cours, avant toute date : rien", exitReason(call, at2(null)), null);
check("le stop passe avant la date", exitReason(call, at2(140, "2027-01-04", 950)), "STOP");

// ── Comptes ──
// Trésorerie 358,70 $ ; 2 contrats à 4,10 côté acheteur = 820 $ ; un contrat sans acheteur = 0
check("valeur de liquidation", equityCents(35_870, [{ contracts: 2, bid: 4.1 }, { contracts: 1, bid: null }]), { positionsCents: 82_000, equityCents: 117_870 });
check("faillite : moins de 25 $, sans position ni ordre", [isBankrupt({ equityCents: 2_499, openPositions: 0, pendingOrders: 0 }), isBankrupt({ equityCents: 2_500, openPositions: 0, pendingOrders: 0 })], [true, false]);
check("pas de faillite tant qu'une position ou un ordre vit", [isBankrupt({ equityCents: 0, openPositions: 1, pendingOrders: 0 }), isBankrupt({ equityCents: 0, openPositions: 0, pendingOrders: 1 })], [false, false]);

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nPortefeuille simulé : tous les contrôles passent.");
