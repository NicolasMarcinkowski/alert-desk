/* Contrôle des règles pures des plans suivis (validation, alertes de sortie, dates, rattachement). */
import {
  afterSessions,
  alertExpiry,
  daysBetween,
  defaultExitBy,
  exitAlerts,
  needsBrokerOrders,
  parsePlan,
  pickRoundTrip,
  planLabel,
} from "../../src/lib/plans/plan.ts";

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

// --- Dates (jours calendaires, comptés à la main)
check("4 → 15 janv. = 11 jours", daysBetween("2027-01-04", "2027-01-15"), 11);
check("21 janv. → 19 févr. = 29 jours", daysBetween("2027-01-21", "2027-02-19"), 29);
// 46 jours d'échéance : 21 jours avant le 19 févr. = 29 janv.
check("date limite, 46 jours", defaultExitBy("2027-02-19", "2027-01-04"), "2027-01-29");
check("date limite, 30 jours pile", defaultExitBy("2027-02-19", "2027-01-20"), "2027-01-29");
check("date limite, 29 jours = veille", defaultExitBy("2027-02-19", "2027-01-21"), "2027-02-18");
check("date limite, 2 jours = veille", defaultExitBy("2027-02-19", "2027-02-17"), "2027-02-18");
check("date limite, 1 jour = aucune", defaultExitBy("2027-02-19", "2027-02-18"), null);
check("date limite, 0DTE = aucune", defaultExitBy("2027-02-19", "2027-02-19"), null);
// 10 séances = 14 jours ; 20 séances = 28 jours ; 3 séances = 4,2 → 5 jours
check("10 séances après le 4 janv.", afterSessions("2027-01-04", 10), "2027-01-18");
check("20 séances après le 4 janv.", afterSessions("2027-01-04", 20), "2027-02-01");
check("3 séances après le 4 janv.", afterSessions("2027-01-04", 3), "2027-01-09");
check("6 jours : ordres chez le courtier", needsBrokerOrders("2027-01-10", "2027-01-04"), true);
check("7 jours : alertes suffisantes", needsBrokerOrders("2027-01-11", "2027-01-04"), false);
check("fin d'alerte = 22:00 UTC le jour d'échéance", alertExpiry("2027-01-15").toISOString(), "2027-01-15T22:00:00.000Z");

// --- Libellé
check("libellé call", planLabel({ symbol: "NVDA", expiry: "2027-01-15", strike: 150, putCall: "CALL" }), "NVDA 15 JAN 27 150 C");
check("libellé put, strike décimal", planLabel({ symbol: "SPY", expiry: "2027-03-19", strike: 602.5, putCall: "PUT" }), "SPY 19 MAR 27 602,5 P");

// --- Validation
const ctx: { today: string; spot: number | null } = { today: "2027-01-04", spot: 150.5 };
const call = {
  origin: "MANUAL", symbol: " nvda ", putCall: "CALL", strike: 150, expiry: "2027-01-15",
  quantity: 2, entryPremium: 5.2, targetSpot: 160, stopSpot: 144, exitBy: "2027-01-14",
};
const callPlan = {
  origin: "MANUAL", originId: null, symbol: "NVDA", putCall: "CALL", strike: 150, expiry: "2027-01-15",
  quantity: 2, entryPremium: 5.2, targetSpot: 160, stopSpot: 144, exitBy: "2027-01-14",
  premiumTargetPct: null, premiumStopPct: null,
};
check("call valide, normalisé", parsePlan(call, ctx), { plan: callPlan });
const put = { ...call, putCall: "PUT", targetSpot: 140, stopSpot: 156 };
check("put valide", "plan" in parsePlan(put, ctx), true);
check("sans objectif ni stop ni date", parsePlan({ ...call, targetSpot: null, stopSpot: "", exitBy: undefined }, ctx), {
  plan: { ...callPlan, targetSpot: null, stopSpot: null, exitBy: null },
});
check("signal suivi", "plan" in parsePlan({ ...call, origin: "SETUP", originId: "abc" }, ctx), true);

const error = (patch: object, c = ctx) => {
  const r = parsePlan({ ...call, ...patch }, c);
  return "error" in r ? r.error : null;
};
check("corps absent", parsePlan(null, ctx), { error: "corps JSON attendu" });
check("origine inconnue", error({ origin: "IA" }), "origine invalide");
check("saisie libre avec originId", error({ originId: "abc" }), "originId requis pour un signal ou une alerte, interdit sinon");
check("signal sans originId", error({ origin: "SETUP" }), "originId requis pour un signal ou une alerte, interdit sinon");
check("symbole invalide", error({ symbol: "NV DA" }), "symbole invalide");
check("ni call ni put", error({ putCall: "C" }), "call ou put requis");
check("strike nul", error({ strike: 0 }), "strike invalide");
check("échéance inexistante", error({ expiry: "2027-02-30" }), "échéance invalide");
check("échéance passée", error({ expiry: "2027-01-03", exitBy: null }), "échéance déjà passée");
check("échéance du jour acceptée (0DTE)", error({ expiry: "2027-01-04", exitBy: null }), null);
check("demi-contrat", error({ quantity: 1.5 }), "nombre de contrats invalide");
check("prime nulle", error({ entryPremium: 0 }), "prime payée invalide");
check("objectif non numérique", error({ targetSpot: "160" }), "objectif invalide");
check("call : objectif sous le stop", error({ targetSpot: 143 }, { ...ctx, spot: null }), "pour un call, l'objectif doit être au-dessus du stop");
check("put : objectif au-dessus du stop", error({ putCall: "PUT", targetSpot: 160, stopSpot: 144 }, { ...ctx, spot: null }), "pour un put, l'objectif doit être en dessous du stop");
check("call : objectif déjà franchi", error({ targetSpot: 150.5 }), "objectif déjà franchi (cours 150.5)");
check("call : stop déjà franchi", error({ stopSpot: 150.5 }), "stop déjà franchi (cours 150.5)");
check("put : objectif déjà franchi", error({ putCall: "PUT", targetSpot: 151, stopSpot: 156 }), "objectif déjà franchi (cours 150.5)");
check("put : stop déjà franchi", error({ putCall: "PUT", targetSpot: 140, stopSpot: 150 }), "stop déjà franchi (cours 150.5)");
// Sans cours connu, seuls les niveaux entre eux sont contrôlés
check("sans cours : objectif sous l'ancien cours accepté", error({ targetSpot: 149, stopSpot: 144 }, { ...ctx, spot: null }), null);
check("date limite après l'échéance", error({ exitBy: "2027-01-16" }), "la date limite doit tomber entre aujourd'hui et l'échéance");
check("date limite passée", error({ exitBy: "2027-01-03" }), "la date limite doit tomber entre aujourd'hui et l'échéance");
check("date limite = échéance acceptée", error({ exitBy: "2027-01-15" }), null);
// Sorties sur la prime, en % de la prime payée
const premium = (patch: object) => {
  const r = parsePlan({ ...call, ...patch }, ctx);
  return "plan" in r ? [r.plan.premiumTargetPct, r.plan.premiumStopPct] : r.error;
};
check("gain visé et perte acceptée", premium({ premiumTargetPct: 100, premiumStopPct: 50 }), [100, 50]);
check("champs vides : aucune sortie sur prime", premium({ premiumTargetPct: "", premiumStopPct: null }), [null, null]);
check("gain visé de 1 000 % : accepté", premium({ premiumTargetPct: 1000 }), [1000, null]);
check("gain visé nul", premium({ premiumTargetPct: 0 }), "gain visé sur la prime invalide");
check("perte de 100 % : ce n'est plus une sortie", premium({ premiumStopPct: 100 }), "perte acceptée sur la prime invalide (moins de 100 %)");

// --- Alertes de sortie
const label = "NVDA 15 JAN 27 150 C";
check("call : objectif au-dessus, stop en dessous", exitAlerts(callPlan as never), [
  { role: "target", type: "PRICE_ABOVE", threshold: 160, note: `Plan ${label} : objectif atteint, vendre` },
  { role: "stop", type: "PRICE_BELOW", threshold: 144, note: `Plan ${label} : stop touché, sortir` },
]);
check(
  "put : sens inversés",
  exitAlerts({ ...callPlan, putCall: "PUT", targetSpot: 140, stopSpot: 156 } as never).map((a) => [a.role, a.type, a.threshold]),
  [["target", "PRICE_BELOW", 140], ["stop", "PRICE_ABOVE", 156]]
);
check("objectif seul", exitAlerts({ ...callPlan, stopSpot: null } as never).map((a) => a.role), ["target"]);
check("aucun niveau = aucune alerte", exitAlerts({ ...callPlan, targetSpot: null, stopSpot: null } as never), []);

// --- Rattachement au trade importé (fenêtre de 24 h)
const T = Date.UTC(2027, 0, 4, 15, 0);
const H = 3_600_000;
check("le plus proche", pickRoundTrip(T, [{ id: "a", openedAt: T - 2 * H }, { id: "b", openedAt: T + H / 2 }]), "b");
check("ouvert avant la déclaration", pickRoundTrip(T, [{ id: "a", openedAt: T - 3 * H }]), "a");
check("24 h pile : accepté", pickRoundTrip(T, [{ id: "a", openedAt: T + 24 * H }]), "a");
check("25 h : refusé", pickRoundTrip(T, [{ id: "a", openedAt: T + 25 * H }]), null);
check("égalité : le premier", pickRoundTrip(T, [{ id: "a", openedAt: T - H }, { id: "b", openedAt: T + H }]), "a");
check("aucun candidat", pickRoundTrip(T, []), null);
// Un aller-retour de la veille sur le même contrat, déjà clos : ce n'est pas la position déclarée
check("clos avant la déclaration : écarté", pickRoundTrip(T, [{ id: "a", openedAt: T - 20 * H, closedAt: T - 18 * H }]), null);
check(
  "clos avant la déclaration : le trade encore ouvert est retenu, même plus loin",
  pickRoundTrip(T, [{ id: "a", openedAt: T - H, closedAt: T - H / 2 }, { id: "b", openedAt: T + 3 * H, closedAt: null }]),
  "b"
);
check("clos après la déclaration : retenu", pickRoundTrip(T, [{ id: "a", openedAt: T - H, closedAt: T + 2 * H }]), "a");
check("clos à l'instant de la déclaration : retenu", pickRoundTrip(T, [{ id: "a", openedAt: T - H, closedAt: T }]), "a");

// Renforcement : position détenue depuis le 20 déc. (T0), un call de plus le 4 janv. —
// aucun nouveau trade, T0 est retenu une fois la fenêtre passée
const D = 24 * H;
const T0 = { id: "t0", openedAt: T - 15 * D, closedAt: null };
check("renforcement : sans heure, fenêtre seule", pickRoundTrip(T, [T0]), null);
check("renforcement : fenêtre pas encore passée, on attend", pickRoundTrip(T, [T0], T + 23 * H), null);
check("renforcement : fenêtre passée, T0 ouvert retenu", pickRoundTrip(T, [T0], T + 24 * H), "t0");
check("renforcement : T0 clos après la déclaration, retenu", pickRoundTrip(T, [{ ...T0, closedAt: T + 6 * D }], T + 7 * D), "t0");
check("renforcement : T0 clos avant la déclaration, jamais", pickRoundTrip(T, [{ ...T0, closedAt: T - H }], T + 7 * D), null);
check(
  "renforcement : un trade dans la fenêtre passe devant",
  pickRoundTrip(T, [T0, { id: "t1", openedAt: T + 2 * H, closedAt: null }], T + 7 * D),
  "t1"
);
check(
  "renforcement : le plus récemment ouvert des trades détenus",
  pickRoundTrip(T, [T0, { id: "t2", openedAt: T - 3 * D, closedAt: null }], T + 2 * D),
  "t2"
);
check(
  "ouvert après la fenêtre : jamais, même tard",
  pickRoundTrip(T, [{ id: "a", openedAt: T + 25 * H, closedAt: null }], T + 30 * D),
  null
);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Plans suivis : tous les contrôles passent.");
